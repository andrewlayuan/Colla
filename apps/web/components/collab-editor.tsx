'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { EditorContent, useEditor } from '@tiptap/react';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import { HocuspocusProvider } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { COLLAB_FIELD, editorExtensions } from '@colla/editor';

interface CollabTicket {
  token: string;
  documentName: string;
  mode: 'edit' | 'read';
  url: string;
}

type Phase = 'idle' | 'starting' | 'live' | 'blocked' | 'failed';
type Link = 'connecting' | 'connected' | 'disconnected';

const COLORS = ['#5b8def', '#e5645c', '#3fb27f', '#d98e2b', '#9b6bdf', '#2aa6b8', '#c9568f'];

function colorFor(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

async function fetchTicket(pageId: string): Promise<{ ticket?: CollabTicket; error?: string; blocked?: boolean }> {
  try {
    const res = await fetch(`/api/pages/${pageId}/collab-token`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    const data = (await res.json().catch(() => null)) as
      | (CollabTicket & { error?: { message?: string } })
      | { error?: { message?: string } }
      | null;
    if (res.ok && data && 'token' in data) return { ticket: data as CollabTicket };
    const message = (data as { error?: { message?: string } } | null)?.error?.message;
    return { error: message ?? `无法进入协同编辑（${res.status}）`, blocked: res.status === 409 };
  } catch {
    return { error: '网络异常，无法进入协同编辑' };
  }
}

export function CollabEditor({
  pageId,
  userId,
  userName,
}: {
  pageId: string;
  userId: string;
  userName: string;
}) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [session, setSession] = useState<{
    provider: HocuspocusProvider;
    doc: Y.Doc;
    readOnly: boolean;
  } | null>(null);
  const sessionRef = useRef<typeof session>(null);

  const stop = useCallback(
    (refresh: boolean) => {
      const current = sessionRef.current;
      sessionRef.current = null;
      if (current) {
        current.provider.destroy();
        current.doc.destroy();
      }
      setSession(null);
      setPhase('idle');
      // 服务端在最后一个人离开时立刻落盘，稍等片刻再刷新正文
      if (refresh) setTimeout(() => router.refresh(), 900);
    },
    [router],
  );

  useEffect(() => () => stop(false), [stop]);

  const start = useCallback(async () => {
    setPhase('starting');
    setMessage(null);
    const { ticket, error, blocked } = await fetchTicket(pageId);
    if (!ticket) {
      setMessage(error ?? '无法进入协同编辑');
      setPhase(blocked ? 'blocked' : 'failed');
      return;
    }

    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      url: ticket.url,
      name: ticket.documentName,
      document: doc,
      // 令牌只有 2 分钟有效，每次（重）连接都重新换取
      token: async () => {
        const next = await fetchTicket(pageId);
        if (!next.ticket) throw new Error(next.error ?? 'token');
        return next.ticket.token;
      },
      onAuthenticationFailed: () => {
        setMessage('权限已变更或登录已过期，协同连接已断开');
        stop(true);
        setPhase('failed');
      },
    });
    const next = { provider, doc, readOnly: ticket.mode === 'read' };
    sessionRef.current = next;
    setSession(next);
    setPhase('live');
  }, [pageId, stop]);

  if (phase === 'idle' || phase === 'starting' || phase === 'blocked' || phase === 'failed') {
    return (
      <div style={{ marginTop: 14 }}>
        <button className="primary" type="button" onClick={start} disabled={phase === 'starting'}>
          {phase === 'starting' ? '正在连接…' : '实时协同编辑'}
        </button>
        {message ? (
          <p className="hint" role="status" style={{ marginTop: 8 }}>
            {message}
            {phase === 'blocked' ? '（可使用下方的普通编辑）' : ''}
          </p>
        ) : (
          <p className="hint" style={{ marginTop: 8 }}>
            多人同时编辑同一页，改动实时同步并自动保存为新版本。
          </p>
        )}
      </div>
    );
  }

  return session ? (
    <LiveEditor
      key={session.doc.guid}
      provider={session.provider}
      doc={session.doc}
      readOnly={session.readOnly}
      user={{ name: userName, color: colorFor(userId) }}
      onLeave={() => stop(true)}
    />
  ) : null;
}

function LiveEditor({
  provider,
  doc,
  readOnly,
  user,
  onLeave,
}: {
  provider: HocuspocusProvider;
  doc: Y.Doc;
  readOnly: boolean;
  user: { name: string; color: string };
  onLeave: () => void;
}) {
  const [link, setLink] = useState<Link>('connecting');
  const [synced, setSynced] = useState(false);
  const [peers, setPeers] = useState<string[]>([]);

  useEffect(() => {
    const onStatus = ({ status }: { status: string }) =>
      setLink(
        status === 'connected' ? 'connected' : status === 'connecting' ? 'connecting' : 'disconnected',
      );
    const onSynced = ({ state }: { state: boolean }) => setSynced(state);
    const onAwareness = () => {
      const states = provider.awareness?.getStates();
      if (!states) return;
      const names: string[] = [];
      states.forEach((state, clientId) => {
        if (clientId === provider.awareness?.clientID) return;
        const name = (state as { user?: { name?: unknown } }).user?.name;
        if (typeof name === 'string' && name) names.push(name);
      });
      setPeers(Array.from(new Set(names)));
    };
    provider.on('status', onStatus);
    provider.on('synced', onSynced);
    provider.on('awarenessChange', onAwareness);
    return () => {
      provider.off('status', onStatus);
      provider.off('synced', onSynced);
      provider.off('awarenessChange', onAwareness);
    };
  }, [provider]);

  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: !readOnly,
      extensions: [
        ...editorExtensions(),
        Collaboration.configure({ document: doc, field: COLLAB_FIELD }),
        CollaborationCaret.configure({
          provider,
          user,
          render: (peer) => {
            const caret = document.createElement('span');
            caret.className = 'collab-caret';
            const color = typeof peer.color === 'string' && /^#[0-9a-f]{6}$/i.test(peer.color) ? peer.color : '#5b8def';
            caret.style.setProperty('--caret-color', color);
            const label = document.createElement('div');
            label.className = 'collab-caret-label';
            label.textContent = String(peer.name ?? '');
            caret.appendChild(label);
            return caret;
          },
        }),
      ],
      editorProps: {
        attributes: { class: 'collab-surface', 'aria-label': '协同编辑区' },
      },
    },
    [provider, doc, readOnly],
  );

  const stateText =
    link === 'connected'
      ? synced
        ? readOnly
          ? '只读 · 已同步'
          : '已同步 · 自动保存'
        : '同步中…'
      : link === 'connecting'
        ? '连接中…'
        : '已断线，正在重连（本地改动会在恢复后同步）';

  return (
    <div className="collab-wrap">
      <div className="row collab-bar">
        <span className={`badge ${link === 'connected' && synced ? '' : 'neutral'}`}>{stateText}</span>
        <span className="meta">
          {peers.length > 0 ? `同时在线：${peers.join('、')}` : '目前只有你'}
        </span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={onLeave}>
          结束编辑
        </button>
      </div>
      {readOnly ? <p className="hint">你对本页只有读取权限，可实时查看他人编辑。</p> : null}
      <EditorContent editor={editor} />
    </div>
  );
}

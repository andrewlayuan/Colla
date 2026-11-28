import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession, listSpaces } from '../../lib/api';
import { createSpaceAction } from '../../lib/actions';

export const dynamic = 'force-dynamic';

const TEMPLATES = [
  { value: 'agent-handbook', label: 'Agent 手册' },
  { value: 'repo-map', label: '仓库地图' },
  { value: 'adr', label: 'ADR 决策库' },
  { value: 'runbook', label: 'Runbook' },
  { value: 'blank', label: '空白空间' },
];

export default async function SpacesPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await getSession();
  if (!session.authenticated) redirect('/login');

  const [spaces, params] = await Promise.all([listSpaces(), searchParams]);

  return (
    <>
      <h1>空间</h1>
      <p className="subtitle">
        每个空间是一个上下文容器：手册、仓库地图、ADR、Runbook 都沉淀在这里，人和 Agent 读同一份。
      </p>

      {params.error ? <div className="notice">{params.error}</div> : null}

      {spaces.length === 0 ? (
        <div className="empty">还没有空间。先建一个「研发」空间，从 Agent 手册模板开始。</div>
      ) : (
        <div className="grid">
          {spaces.map((space) => (
            <Link key={space.id} href={`/spaces/${space.id}`} className="space-card">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{space.name}</strong>
                <span className="badge">{space.role}</span>
              </div>
              <span className="meta">
                key = {space.key} · {space.memberCount} 名成员
              </span>
              {space.description ? <span className="meta">{space.description}</span> : null}
            </Link>
          ))}
        </div>
      )}

      <h2>新建空间</h2>
      <form action={createSpaceAction} className="card" style={{ display: 'grid', gap: 4 }}>
        <div className="row" style={{ gap: 12, alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 180px' }}>
            <label htmlFor="name">名称</label>
            <input id="name" name="name" required maxLength={80} placeholder="研发中心" />
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <label htmlFor="key">标识（小写字母/数字/连字符）</label>
            <input
              id="key"
              name="key"
              required
              pattern="[a-z0-9][a-z0-9-]*"
              minLength={2}
              maxLength={40}
              placeholder="eng"
            />
          </div>
          <div style={{ flex: '1 1 180px' }}>
            <label htmlFor="template">模板</label>
            <select id="template" name="template" defaultValue="agent-handbook">
              {TEMPLATES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <button className="primary" type="submit" style={{ height: 38 }}>
            创建
          </button>
        </div>
      </form>

      <p className="hint">
        当前登录：{session.principal?.displayName}
        {session.principal?.isPlatformAdmin ? '（平台管理员）' : ''}
      </p>
    </>
  );
}

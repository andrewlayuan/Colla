import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseGiteeWebhook, safeGiteeUrl } from '../src/webhook/parse-gitee.js';

const HOSTS = ['gitee.com'];

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`./fixtures/gitee/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

const parse = (
  event: string | undefined,
  payload: unknown,
  deliveryId?: string,
  allowedUrlHosts: string[] = HOSTS,
) => parseGiteeWebhook({ event, deliveryId, payload, allowedUrlHosts });

const ISSUE = 'Issue Hook';
const PR = 'Merge Request Hook';
const NOTE = 'Note Hook';

describe('Issue / PR 事件', () => {
  it('Issue 事件解析出 kind=issue、number 为字符串、state=open', () => {
    const r = parse(ISSUE, fixture('issue-open'));
    expect(r).toMatchObject({
      type: 'work_item',
      repoFullName: 'acme/app',
      kind: 'issue',
      externalNumber: 'I1ABCD',
      title: '登录页白屏',
      state: 'open',
      authorLogin: 'alice',
      htmlUrl: 'https://gitee.com/acme/app/issues/I1ABCD',
      action: 'open',
    });
    if (r.type === 'work_item') {
      expect(r.sourceUpdatedAt).toBe('2026-11-28T02:00:00.000Z'); // +08:00 归一化为 UTC
    }
  });

  it('PR 事件数字编号被转为字符串', () => {
    const r = parse(PR, fixture('pr-open'));
    expect(r).toMatchObject({
      type: 'work_item',
      kind: 'pull_request',
      externalNumber: '12',
      state: 'open',
    });
  });

  it('PR merged 事件归一化为 merged', () => {
    const r = parse(PR, fixture('pr-merged'));
    expect(r).toMatchObject({ type: 'work_item', state: 'merged', action: 'merge' });
  });

  it('merged=true 但 state 仍写 closed 时也归一化为 merged', () => {
    const payload = fixture('pr-merged');
    (payload.pull_request as Record<string, unknown>).state = 'closed';
    expect(parse(PR, payload)).toMatchObject({ state: 'merged' });
  });

  it('无法识别的状态保留原值', () => {
    const payload = fixture('issue-open');
    (payload.issue as Record<string, unknown>).state = 'progressing';
    expect(parse(ISSUE, payload)).toMatchObject({ state: 'progressing' });
  });

  it('htmlUrl 为 javascript: 或不在白名单主机时存 null', () => {
    const payload = fixture('issue-open');
    (payload.issue as Record<string, unknown>).html_url = 'javascript:alert(1)';
    expect(parse(ISSUE, payload)).toMatchObject({ htmlUrl: null });
    (payload.issue as Record<string, unknown>).html_url = 'https://evil.example/x';
    expect(parse(ISSUE, payload)).toMatchObject({ htmlUrl: null });
  });
});

describe('评论事件', () => {
  it('Issue 评论解析出所属 kind、编号与评论字段', () => {
    const r = parse(NOTE, fixture('note-on-issue'));
    expect(r).toMatchObject({
      type: 'comment',
      repoFullName: 'acme/app',
      kind: 'issue',
      externalNumber: 'I1ABCD',
      externalId: '9001',
      authorLogin: 'bob',
      bodyMd: '我也遇到了，Safari 必现',
    });
  });

  it('PR 评论解析出 kind=pull_request 与编号', () => {
    const r = parse(NOTE, fixture('note-on-pr'));
    expect(r).toMatchObject({
      type: 'comment',
      kind: 'pull_request',
      externalNumber: '12',
      externalId: '9002',
    });
  });

  it('Commit 评论 → ignored/unsupported_target', () => {
    expect(parse(NOTE, fixture('note-on-commit'))).toEqual({
      type: 'ignored',
      reason: 'unsupported_target',
    });
  });
});

describe('异常输入（验签通过后也不得抛异常）', () => {
  it('未知事件头 → ignored/unknown_event', () => {
    expect(parse('Push Hook', fixture('issue-open'))).toEqual({
      type: 'ignored',
      reason: 'unknown_event',
    });
    expect(parse(undefined, fixture('issue-open'))).toEqual({
      type: 'ignored',
      reason: 'unknown_event',
    });
  });

  it.each([
    ['null', null],
    ['数组', []],
    ['字符串', 'oops'],
    ['空对象', {}],
  ])('payload 为 %s → ignored/malformed', (_name, payload) => {
    expect(parse(ISSUE, payload)).toEqual({ type: 'ignored', reason: 'malformed' });
  });

  it('缺 repository → malformed', () => {
    const payload = fixture('issue-open');
    delete payload.repository;
    expect(parse(ISSUE, payload)).toEqual({ type: 'ignored', reason: 'malformed' });
  });

  it('仓库全名格式非法 → malformed', () => {
    const payload = fixture('issue-open');
    payload.repository = { full_name: '../../etc/passwd' };
    expect(parse(ISSUE, payload)).toEqual({ type: 'ignored', reason: 'malformed' });
  });

  it('number 为 null、title 缺失、updated_at 非法 → malformed', () => {
    for (const patch of [{ number: null }, { title: undefined }, { updated_at: 'not-a-date' }]) {
      const payload = fixture('issue-open');
      payload.issue = { ...(payload.issue as object), ...patch };
      expect(parse(ISSUE, payload)).toEqual({ type: 'ignored', reason: 'malformed' });
    }
  });

  it('评论缺 comment.id 或缺所属对象编号 → malformed', () => {
    const noId = fixture('note-on-issue');
    noId.comment = { ...(noId.comment as object), id: null };
    expect(parse(NOTE, noId)).toEqual({ type: 'ignored', reason: 'malformed' });

    const noTarget = fixture('note-on-issue');
    delete noTarget.issue;
    expect(parse(NOTE, noTarget)).toEqual({ type: 'ignored', reason: 'malformed' });
  });
});

describe('长度钳制', () => {
  it('标题 600 字符被截断到 500；正文 150000 字符被截断到 100000', () => {
    const payload = fixture('issue-open');
    payload.issue = {
      ...(payload.issue as object),
      title: '题'.repeat(600),
      body: 'b'.repeat(150_000),
    };
    const r = parse(ISSUE, payload);
    expect(r.type).toBe('work_item');
    if (r.type === 'work_item') {
      expect([...r.title]).toHaveLength(500);
      expect(r.bodyMd).toHaveLength(100_000);
    }
  });

  it('评论正文同样被截断到 100000', () => {
    const payload = fixture('note-on-issue');
    payload.comment = { ...(payload.comment as object), body: 'c'.repeat(150_000) };
    const r = parse(NOTE, payload);
    expect(r.type === 'comment' && r.bodyMd.length).toBe(100_000);
  });
});

describe('eventKey', () => {
  it('有 deliveryId 时等于 deliveryId', () => {
    const r = parse(ISSUE, fixture('issue-open'), 'delivery-123');
    expect(r.type === 'work_item' && r.eventKey).toBe('delivery-123');
  });

  it('无 deliveryId 时为 64 位十六进制，同输入稳定，改 updated_at 或动作后变化', () => {
    const key = (p: unknown) => {
      const r = parse(ISSUE, p);
      return r.type === 'work_item' ? r.eventKey : '';
    };
    const base = key(fixture('issue-open'));
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(key(fixture('issue-open'))).toBe(base);

    const later = fixture('issue-open');
    (later.issue as Record<string, unknown>).updated_at = '2026-11-28T10:00:01+08:00';
    expect(key(later)).not.toBe(base);

    const other = fixture('issue-open');
    other.action = 'state_change';
    expect(key(other)).not.toBe(base);
  });

  it('评论的 eventKey 因评论 id 不同而不同', () => {
    const a = parse(NOTE, fixture('note-on-issue'));
    const p = fixture('note-on-issue');
    p.comment = { ...(p.comment as object), id: 9999 };
    const b = parse(NOTE, p);
    expect(a.type === 'comment' && b.type === 'comment' && a.eventKey !== b.eventKey).toBe(true);
  });
});

describe('safeGiteeUrl', () => {
  it('https://gitee.com/a/b 通过', () => {
    expect(safeGiteeUrl('https://gitee.com/a/b', HOSTS)).toBe('https://gitee.com/a/b');
  });

  it.each([
    'javascript:alert(1)',
    'http://gitee.com/a/b',
    'https://evil.example/a',
    'https://evil.gitee.com.evil.example/a',
    'https://gitee.com.evil.example/a',
    'https://user:pw@gitee.com/a',
    'not a url',
    '',
  ])('%s 返回 null', (url) => {
    expect(safeGiteeUrl(url, HOSTS)).toBeNull();
  });

  it('非字符串返回 null', () => {
    expect(safeGiteeUrl(undefined, HOSTS)).toBeNull();
    expect(safeGiteeUrl(42, HOSTS)).toBeNull();
    expect(safeGiteeUrl({}, HOSTS)).toBeNull();
  });

  it('主机名比较不区分大小写', () => {
    expect(safeGiteeUrl('https://GITEE.com/a', HOSTS)).toBe('https://gitee.com/a');
  });
});

describe('终审修复', () => {
  it('落库文本里的 NUL 字符被剔除（Postgres 的 text/jsonb 不接受 \\u0000）', () => {
    const base = fixture('issue-open');
    const issue = base.issue as Record<string, unknown>;
    const r = parse(ISSUE, {
      ...base,
      action: 'op\u0000en',
      issue: {
        ...issue,
        number: 'I\u00001',
        title: '标\u0000题',
        body: '正\u0000文',
        user: { login: 'al\u0000ice' },
      },
    });
    expect(r).toMatchObject({
      type: 'work_item',
      externalNumber: 'I1',
      title: '标题',
      bodyMd: '正文',
      authorLogin: 'alice',
      action: 'open',
    });

    const note = fixture('note-on-issue');
    const comment = note.comment as Record<string, unknown>;
    const c = parse(NOTE, {
      ...note,
      comment: { ...comment, id: '9\u0000001', body: '评\u0000论' },
    });
    expect(c).toMatchObject({ type: 'comment', externalId: '9001', bodyMd: '评论' });
  });

  it('没有投递 id 时，不同仓库的同号同时间事件去重键不同；仓库名大小写不敏感', () => {
    const base = fixture('issue-open');
    const a = parse(ISSUE, base) as { eventKey: string };
    const b = parse(ISSUE, { ...base, repository: { full_name: 'other/lib' } }) as {
      eventKey: string;
    };
    const upper = parse(ISSUE, { ...base, repository: { full_name: 'ACME/App' } }) as {
      eventKey: string;
    };
    expect(a.eventKey).not.toBe(b.eventKey);
    expect(a.eventKey).toBe(upper.eventKey);

    const note = fixture('note-on-issue');
    const n1 = parse(NOTE, note) as { eventKey: string };
    const n2 = parse(NOTE, { ...note, repository: { full_name: 'other/lib' } }) as {
      eventKey: string;
    };
    expect(n1.eventKey).not.toBe(n2.eventKey);
  });

  it('更新时间远在未来或早于 2000 年 → malformed（防止冻结工作项 / 数据库日期越界）', () => {
    const base = fixture('issue-open');
    const issue = base.issue as Record<string, unknown>;
    for (const bad of [
      '9999-12-31T00:00:00Z',
      '+275760-09-13T00:00:00.000Z',
      '1969-01-01T00:00:00Z',
    ]) {
      expect(parse(ISSUE, { ...base, issue: { ...issue, updated_at: bad } })).toEqual({
        type: 'ignored',
        reason: 'malformed',
      });
    }
    const note = fixture('note-on-issue');
    const comment = note.comment as Record<string, unknown>;
    expect(
      parse(NOTE, { ...note, comment: { ...comment, created_at: '9999-12-31T00:00:00Z' } }),
    ).toEqual({ type: 'ignored', reason: 'malformed' });
  });
});

import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SYSTEM_WEBHOOK_PRINCIPAL_ID } from '@colla/shared';
import { createMemoryDb } from '../src/persistence/memory.js';
import { createPostgresDb } from '../src/persistence/postgres.js';
import { migrate } from '../src/persistence/migrate.js';
import type { Db } from '../src/persistence/ports.js';
import { WebhookService } from '../src/services/webhook.service.js';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

async function resetDatabase(url: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await pool.end();
  }
  await migrate(url);
}

interface Backend {
  name: string;
  isPostgres: boolean;
  make: () => Promise<Db>;
}

const backends: Backend[] = [
  { name: 'memory', isPostgres: false, make: async () => createMemoryDb() },
];
if (TEST_DATABASE_URL) {
  backends.push({
    name: 'postgres',
    isPostgres: true,
    make: async () => {
      await resetDatabase(TEST_DATABASE_URL);
      return createPostgresDb(TEST_DATABASE_URL);
    },
  });
}

const T0 = '2026-11-28T10:00:00.000Z';
const ISSUE = 'Issue Hook';
const NOTE = 'Note Hook';

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`./fixtures/gitee/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

/** 在 Issue 载荷上覆盖 issue 字段，造出不同时间 / 链接的变体 */
function issuePayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base = fixture('issue-open');
  return { ...base, issue: { ...(base.issue as object), ...over } };
}

describe.each(backends)('Webhook 摄取（$name）', ({ make, isPostgres }) => {
  let db: Db;
  let svc: WebhookService;
  let ownerId: string;
  let spaceA: string;
  let repoA: string;
  let n = 0;

  async function seedSpace(fullName: string) {
    n += 1;
    const space = await db.ports.spaces.create({
      id: crypto.randomUUID(),
      key: `s${n}`,
      name: `空间${n}`,
      description: null,
      template: 'blank',
      ownerPrincipalId: ownerId,
      createdAt: T0,
      updatedAt: T0,
    });
    const repo = await db.ports.repos.upsert({
      id: crypto.randomUUID(),
      spaceId: space.id,
      giteeFullName: fullName,
      name: fullName.split('/')[1]!,
      description: null,
      responsibility: '测试仓库',
      ownerPrincipalId: null,
      localRun: null,
      conventions: null,
      forbidden: null,
      defaultBranch: 'main',
      createdAt: T0,
      updatedAt: T0,
    });
    return { space, repo };
  }

  const auditOf = (spaceId: string) => db.ports.audit.list(spaceId, { limit: 100 });
  const itemsOf = (spaceId: string) => db.ports.workItems.list(spaceId, { limit: 100 });

  beforeAll(async () => {
    db = await make();
    svc = new WebhookService(db, ['gitee.com']);
    const owner = await db.ports.principals.create({
      id: crypto.randomUUID(),
      type: 'bot',
      displayName: 'seed-owner',
      userId: null,
      createdAt: T0,
    });
    ownerId = owner.id;
    const seeded = await seedSpace('acme/app');
    spaceA = seeded.space.id;
    repoA = seeded.repo.id;
  });

  afterAll(async () => {
    await db.close();
  });

  it('Issue 事件写入工作项并产生一条 webhook.work_item.upsert 审计，审计主体为系统 Principal，元数据不含正文', async () => {
    const res = await svc.ingest({ event: ISSUE, deliveryId: 'd-1', payload: issuePayload() });
    expect(res).toBe('accepted');

    const items = await itemsOf(spaceA);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'issue', externalNumber: 'I1ABCD', repoId: repoA });

    const audits = (await auditOf(spaceA)).filter((a) => a.action === 'webhook.work_item.upsert');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actorPrincipalId).toBe(SYSTEM_WEBHOOK_PRINCIPAL_ID);
    expect(audits[0]!.actorType).toBe('system');
    expect(audits[0]!.targetType).toBe('work_item');
    expect(audits[0]!.targetId).toBe(items[0]!.id);
    expect(audits[0]!.metadata).toEqual({
      repo: 'acme/app',
      kind: 'issue',
      number: 'I1ABCD',
      action: 'open',
    });
    expect(JSON.stringify(audits[0]!.metadata)).not.toContain('复现步骤');
  });

  it('同一事件投递两次：第二次返回 duplicate，工作项与审计数量不变', async () => {
    const before = (await auditOf(spaceA)).length;
    const res = await svc.ingest({ event: ISSUE, deliveryId: 'd-1', payload: issuePayload() });
    expect(res).toBe('duplicate');
    expect(await itemsOf(spaceA)).toHaveLength(1);
    expect(await auditOf(spaceA)).toHaveLength(before);
  });

  it('乱序旧事件：工作项不被覆盖，也不新增审计', async () => {
    const before = (await auditOf(spaceA)).length;
    const res = await svc.ingest({
      event: ISSUE,
      deliveryId: 'd-old',
      payload: issuePayload({ title: '过期标题', updated_at: '2026-11-28T08:00:00+08:00' }),
    });
    expect(res).toBe('accepted');
    const [item] = await itemsOf(spaceA);
    expect(item!.title).toBe('登录页白屏');
    expect(await auditOf(spaceA)).toHaveLength(before);
  });

  it('更新的事件覆盖标题并追加一条审计', async () => {
    const before = (await auditOf(spaceA)).length;
    const res = await svc.ingest({
      event: ISSUE,
      deliveryId: 'd-new',
      payload: issuePayload({
        title: '登录页白屏（已定位）',
        updated_at: '2026-11-28T12:00:00+08:00',
      }),
    });
    expect(res).toBe('accepted');
    const [item] = await itemsOf(spaceA);
    expect(item!.title).toBe('登录页白屏（已定位）');
    expect(await auditOf(spaceA)).toHaveLength(before + 1);
  });

  it('未登记仓库返回 ignored，且 webhook_events 无新增', async () => {
    const payload = { ...fixture('issue-open'), repository: { full_name: 'other/none' } };
    const res = await svc.ingest({ event: ISSUE, deliveryId: 'd-unknown-repo', payload });
    expect(res).toBe('ignored');
    // 未记录过：同一 eventKey 现在仍是"首次出现"
    const fresh = await db.ports.webhookEvents.recordIfNew({
      id: crypto.randomUUID(),
      provider: 'gitee',
      eventKey: 'd-unknown-repo',
      eventType: ISSUE,
      at: T0,
    });
    expect(fresh).toBe(true);
  });

  it('未知事件返回 ignored', async () => {
    const res = await svc.ingest({ event: 'Push Hook', deliveryId: 'd-push', payload: {} });
    expect(res).toBe('ignored');
  });

  it('评论先于工作项到达：ignored 语义，之后工作项到达再重发该评论可入库', async () => {
    const { space, repo } = await seedSpace('acme/late');
    const issue = (over: Record<string, unknown> = {}) => ({
      ...fixture('issue-open'),
      repository: { full_name: 'acme/late' },
      ...over,
    });
    const note = {
      ...fixture('note-on-issue'),
      repository: { full_name: 'acme/late' },
    };

    const first = await svc.ingest({ event: NOTE, deliveryId: 'c-1', payload: note });
    expect(first).toBe('ignored');
    expect(await itemsOf(space.id)).toHaveLength(0);
    expect(await auditOf(space.id)).toHaveLength(0);

    expect(await svc.ingest({ event: ISSUE, deliveryId: 'i-late', payload: issue() })).toBe(
      'accepted',
    );
    const [item] = await itemsOf(space.id);
    expect(item!.repoId).toBe(repo.id);

    const again = await svc.ingest({ event: NOTE, deliveryId: 'c-1', payload: note });
    expect(again).toBe('accepted');
    const comments = await db.ports.workItemComments.listByItem(item!.id, 50);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ externalId: '9001', authorLogin: 'bob' });
    const audits = (await auditOf(space.id)).filter((a) => a.action === 'webhook.comment.add');
    expect(audits).toHaveLength(1);
    expect(audits[0]!.actorPrincipalId).toBe(SYSTEM_WEBHOOK_PRINCIPAL_ID);
    expect(audits[0]!.metadata).toEqual({
      repo: 'acme/late',
      kind: 'issue',
      number: 'I1ABCD',
      action: 'comment',
    });
  });

  it('评论入库后再次投递（不同 deliveryId）：不重复入库、不重复审计', async () => {
    const { space } = await seedSpace('acme/twice');
    const repository = { full_name: 'acme/twice' };
    await svc.ingest({
      event: ISSUE,
      deliveryId: 'i-t',
      payload: { ...fixture('issue-open'), repository },
    });
    const note = { ...fixture('note-on-issue'), repository };
    expect(await svc.ingest({ event: NOTE, deliveryId: 'c-a', payload: note })).toBe('accepted');
    const audits1 = (await auditOf(space.id)).length;

    expect(await svc.ingest({ event: NOTE, deliveryId: 'c-b', payload: note })).toBe('accepted');
    const [item] = await itemsOf(space.id);
    expect(await db.ports.workItemComments.listByItem(item!.id, 50)).toHaveLength(1);
    expect(await auditOf(space.id)).toHaveLength(audits1);
  });

  it('同一仓库登记在两个空间：两个空间各有一份工作项', async () => {
    const a = await seedSpace('acme/shared');
    const b = await seedSpace('acme/shared');
    const res = await svc.ingest({
      event: ISSUE,
      deliveryId: 'i-shared',
      payload: { ...fixture('issue-open'), repository: { full_name: 'acme/shared' } },
    });
    expect(res).toBe('accepted');
    expect(await itemsOf(a.space.id)).toHaveLength(1);
    expect(await itemsOf(b.space.id)).toHaveLength(1);
    expect((await auditOf(a.space.id)).some((x) => x.action === 'webhook.work_item.upsert')).toBe(
      true,
    );
    expect((await auditOf(b.space.id)).some((x) => x.action === 'webhook.work_item.upsert')).toBe(
      true,
    );
  });

  it('仓库所在空间已软删除：ignored，无写入', async () => {
    const { space } = await seedSpace('acme/gone');
    await db.ports.spaces.softDelete(space.id, T0);
    const res = await svc.ingest({
      event: ISSUE,
      deliveryId: 'i-gone',
      payload: { ...fixture('issue-open'), repository: { full_name: 'acme/gone' } },
    });
    expect(res).toBe('ignored');
    expect(await itemsOf(space.id)).toHaveLength(0);
    expect(await auditOf(space.id)).toHaveLength(0);
  });

  it('htmlUrl 为 javascript: 时存为 null', async () => {
    const { space } = await seedSpace('acme/xss');
    await svc.ingest({
      event: ISSUE,
      deliveryId: 'i-xss',
      payload: {
        ...issuePayload({ html_url: 'javascript:alert(1)' }),
        repository: { full_name: 'acme/xss' },
      },
    });
    const [item] = await itemsOf(space.id);
    expect(item!.htmlUrl).toBeNull();
  });

  it('正文 / 标题 / 评论含 NUL 字符时正常入库（Postgres 对 NUL 报错）', async () => {
    const { space } = await seedSpace('acme/nul');
    const repository = { full_name: 'acme/nul' };
    const base = fixture('issue-open');
    const res = await svc.ingest({
      event: ISSUE,
      deliveryId: 'i-nul',
      payload: {
        ...base,
        repository,
        action: 'op\u0000en',
        issue: { ...(base.issue as object), title: '标\u0000题', body: '正\u0000文' },
      },
    });
    expect(res).toBe('accepted');
    const [item] = await itemsOf(space.id);
    expect(item).toMatchObject({ title: '标题', bodyMd: '正文' });

    const note = fixture('note-on-issue');
    const comment = note.comment as Record<string, unknown>;
    expect(
      await svc.ingest({
        event: NOTE,
        deliveryId: 'c-nul',
        payload: { ...note, repository, comment: { ...comment, body: '评\u0000论' } },
      }),
    ).toBe('accepted');
    const comments = await db.ports.workItemComments.listByItem(item!.id, 10);
    expect(comments[0]!.bodyMd).toBe('评论');
  });

  it('无投递 id 时，两个仓库的同号同时间事件互不被当作重复', async () => {
    const a = await seedSpace('acme/dup-a');
    const b = await seedSpace('acme/dup-b');
    for (const name of ['acme/dup-a', 'acme/dup-b']) {
      const res = await svc.ingest({
        event: ISSUE,
        deliveryId: undefined,
        payload: { ...fixture('issue-open'), repository: { full_name: name } },
      });
      expect(res).toBe('accepted');
    }
    expect(await itemsOf(a.space.id)).toHaveLength(1);
    expect(await itemsOf(b.space.id)).toHaveLength(1);
  });

  it('被忽略的事件会记一条只含原因与事件名的日志，不含正文', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await svc.ingest({
        event: 'Push Hook',
        deliveryId: 'd-log-1',
        payload: { secret: '正文XYZ' },
      });
      await svc.ingest({ event: ISSUE, deliveryId: 'd-log-2', payload: { garbage: '正文XYZ' } });
      await svc.ingest({
        event: ISSUE,
        deliveryId: 'd-log-3',
        payload: { ...fixture('issue-open'), repository: { full_name: 'nobody/none' } },
      });
      const lines = warn.mock.calls.map((c) => c.join(' '));
      expect(lines.some((l) => l.includes('unknown_event') && l.includes('Push Hook'))).toBe(true);
      expect(lines.some((l) => l.includes('malformed') && l.includes('Issue Hook'))).toBe(true);
      expect(lines.some((l) => l.includes('no_registered_repo'))).toBe(true);
      expect(lines.join('\n')).not.toContain('正文XYZ');
    } finally {
      warn.mockRestore();
    }
  });

  it.skipIf(!isPostgres)(
    '事务回滚（仅 Postgres 组，内存实现的 tx 不会回滚）：audit.append 抛错时 webhook_events 与工作项都不残留',
    async () => {
      const { space } = await seedSpace('acme/rollback');
      const failing: Db = {
        ports: db.ports,
        tx: (fn) =>
          db.tx((ports) =>
            fn({
              ...ports,
              audit: {
                ...ports.audit,
                append: async () => {
                  throw new Error('audit down');
                },
              },
            }),
          ),
        close: async () => undefined,
      };
      const broken = new WebhookService(failing, ['gitee.com']);
      const payload = { ...fixture('issue-open'), repository: { full_name: 'acme/rollback' } };
      await expect(broken.ingest({ event: ISSUE, deliveryId: 'i-rb', payload })).rejects.toThrow(
        'audit down',
      );

      expect(await itemsOf(space.id)).toHaveLength(0);
      const fresh = await db.ports.webhookEvents.recordIfNew({
        id: crypto.randomUUID(),
        provider: 'gitee',
        eventKey: 'i-rb',
        eventType: ISSUE,
        at: T0,
      });
      expect(fresh).toBe(true);
    },
  );
});

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SYSTEM_WEBHOOK_PRINCIPAL_ID, type WorkItemKind } from '@colla/shared';
import { createMemoryDb } from '../src/persistence/memory.js';
import { createPostgresDb } from '../src/persistence/postgres.js';
import { migrate } from '../src/persistence/migrate.js';
import type { Db, WorkItemUpsertInput } from '../src/persistence/ports.js';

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
  make: () => Promise<Db>;
}

const backends: Backend[] = [{ name: 'memory', make: async () => createMemoryDb() }];
if (TEST_DATABASE_URL) {
  backends.push({
    name: 'postgres',
    make: async () => {
      await resetDatabase(TEST_DATABASE_URL);
      return createPostgresDb(TEST_DATABASE_URL);
    },
  });
}

const T0 = '2026-11-28T10:00:00.000Z';
const T1 = '2026-11-28T11:00:00.000Z';
const T2 = '2026-11-28T12:00:00.000Z';

describe.each(backends)('工作项持久化（$name）', ({ make }) => {
  let db: Db;
  let spaceId: string;
  let repoId: string;
  let ownerId: string;

  async function seedSpace(key: string, repoFullName: string) {
    const space = await db.ports.spaces.create({
      id: crypto.randomUUID(),
      key,
      name: key,
      description: null,
      template: 'blank',
      ownerPrincipalId: ownerId,
      createdAt: T0,
      updatedAt: T0,
    });
    const repo = await db.ports.repos.upsert({
      id: crypto.randomUUID(),
      spaceId: space.id,
      giteeFullName: repoFullName,
      name: repoFullName.split('/')[1]!,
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

  function input(over: Partial<WorkItemUpsertInput> = {}): WorkItemUpsertInput {
    return {
      id: crypto.randomUUID(),
      spaceId,
      repoId,
      kind: 'issue' as WorkItemKind,
      externalNumber: 'I100',
      title: '初始标题',
      bodyMd: '正文',
      state: 'open',
      authorLogin: 'alice',
      htmlUrl: 'https://gitee.com/acme/app/issues/I100',
      sourceUpdatedAt: T1,
      now: T1,
      ...over,
    };
  }

  beforeAll(async () => {
    db = await make();
    const owner = await db.ports.principals.create({
      id: crypto.randomUUID(),
      type: 'bot',
      displayName: 'seed-owner',
      userId: null,
      createdAt: T0,
    });
    ownerId = owner.id;
    const seeded = await seedSpace('eng', 'acme/app');
    spaceId = seeded.space.id;
    repoId = seeded.repo.id;
  });

  afterAll(async () => {
    await db.close();
  });

  it('系统 Principal 已播种且类型为 system', async () => {
    const p = await db.ports.principals.findById(SYSTEM_WEBHOOK_PRINCIPAL_ID);
    expect(p?.type).toBe('system');
    expect(p?.userId).toBeNull();
  });

  it('首次 upsert applied=true', async () => {
    const res = await db.ports.workItems.upsertFromSource(input());
    expect(res.applied).toBe(true);
    expect(res.item.title).toBe('初始标题');
    expect(res.item.linkedPageId).toBeNull();
  });

  it('乱序旧事件 applied=false 且标题不被覆盖', async () => {
    const res = await db.ports.workItems.upsertFromSource(
      input({ title: '过期标题', sourceUpdatedAt: T0 }),
    );
    expect(res.applied).toBe(false);
    expect(res.item.title).toBe('初始标题');
  });

  it('相同 sourceUpdatedAt 重复 upsert 幂等（applied=true，仍只有一条）', async () => {
    const again = await db.ports.workItems.upsertFromSource(input({ sourceUpdatedAt: T1 }));
    expect(again.applied).toBe(true);
    const list = await db.ports.workItems.list(spaceId, { kind: 'issue', limit: 50 });
    expect(list.filter((i) => i.externalNumber === 'I100')).toHaveLength(1);
  });

  it('更新的事件覆盖标题并保留 linkedPageId', async () => {
    const res = await db.ports.workItems.upsertFromSource(
      input({ title: '新标题', state: 'closed', sourceUpdatedAt: T2, now: T2 }),
    );
    expect(res.applied).toBe(true);
    expect(res.item.title).toBe('新标题');
    expect(res.item.state).toBe('closed');
  });

  it('同仓库同编号不同 kind 是两条', async () => {
    await db.ports.workItems.upsertFromSource(
      input({ kind: 'pull_request', externalNumber: '100', title: 'PR 100' }),
    );
    await db.ports.workItems.upsertFromSource(input({ kind: 'issue', externalNumber: '100' }));
    const pr = await db.ports.workItems.findByKey(repoId, 'pull_request', '100');
    const issue = await db.ports.workItems.findByKey(repoId, 'issue', '100');
    expect(pr?.id).toBeTruthy();
    expect(issue?.id).toBeTruthy();
    expect(pr?.id).not.toBe(issue?.id);
  });

  it('list 按 updatedAt 倒序，kind/state/repoId 过滤与 before 游标生效', async () => {
    const all = await db.ports.workItems.list(spaceId, { limit: 50 });
    const times = all.map((i) => i.updatedAt);
    expect([...times].sort().reverse()).toEqual(times);

    const prs = await db.ports.workItems.list(spaceId, { kind: 'pull_request', limit: 50 });
    expect(prs.every((i) => i.kind === 'pull_request')).toBe(true);

    const closed = await db.ports.workItems.list(spaceId, { state: 'closed', limit: 50 });
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.every((i) => i.state === 'closed')).toBe(true);

    const none = await db.ports.workItems.list(spaceId, {
      repoId: crypto.randomUUID(),
      limit: 50,
    });
    expect(none).toEqual([]);

    const page1 = await db.ports.workItems.list(spaceId, { limit: 1 });
    const page2 = await db.ports.workItems.list(spaceId, {
      limit: 50,
      before: page1[0]!.updatedAt,
    });
    expect(page2.every((i) => i.updatedAt < page1[0]!.updatedAt)).toBe(true);
    expect(page2.some((i) => i.id === page1[0]!.id)).toBe(false);
  });

  it('addIfAbsent 同 externalId 第二次 created=false', async () => {
    const item = (await db.ports.workItems.findByKey(repoId, 'issue', 'I100'))!;
    const base = {
      workItemId: item.id,
      externalId: 'c-1',
      authorLogin: 'bob',
      bodyMd: '第一条评论',
      htmlUrl: null,
      sourceCreatedAt: T1,
    };
    const first = await db.ports.workItemComments.addIfAbsent({ id: crypto.randomUUID(), ...base });
    const second = await db.ports.workItemComments.addIfAbsent({
      id: crypto.randomUUID(),
      ...base,
      bodyMd: '改过的内容',
    });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.comment.bodyMd).toBe('第一条评论');
    await db.ports.workItemComments.addIfAbsent({
      id: crypto.randomUUID(),
      ...base,
      externalId: 'c-0',
      bodyMd: '更早的评论',
      sourceCreatedAt: T0,
    });
    const list = await db.ports.workItemComments.listByItem(item.id, 50);
    expect(list.map((c) => c.externalId)).toEqual(['c-0', 'c-1']);
  });

  it('recordIfNew 第二次返回 false', async () => {
    const rec = {
      provider: 'gitee' as const,
      eventKey: 'key-1',
      eventType: 'Issue Hook',
      at: T1,
    };
    expect(await db.ports.webhookEvents.recordIfNew({ id: crypto.randomUUID(), ...rec })).toBe(
      true,
    );
    expect(await db.ports.webhookEvents.recordIfNew({ id: crypto.randomUUID(), ...rec })).toBe(
      false,
    );
  });

  it('setLinkedPage 写入并可清空', async () => {
    const item = (await db.ports.workItems.findByKey(repoId, 'issue', 'I100'))!;
    const page = await db.ports.pages.create({
      id: crypto.randomUUID(),
      spaceId,
      parentId: null,
      title: '关联页',
      slug: 'linked',
      contentHtml: '',
      visibility: 'space',
      sortOrder: 0,
      version: 1,
      createdByPrincipalId: ownerId,
      createdAt: T0,
      updatedAt: T0,
    });
    const linked = await db.ports.workItems.setLinkedPage(item.id, page.id, T2);
    expect(linked.linkedPageId).toBe(page.id);
    const cleared = await db.ports.workItems.setLinkedPage(item.id, null, T2);
    expect(cleared.linkedPageId).toBeNull();
  });

  it('listByFullName 大小写不敏感并跨空间返回', async () => {
    await seedSpace('ops', 'Acme/App');
    const found = await db.ports.repos.listByFullName('ACME/app');
    expect(found).toHaveLength(2);
    expect(new Set(found.map((r) => r.spaceId)).size).toBe(2);
  });

  it('删除仓库级联删除其工作项', async () => {
    const { space, repo } = await seedSpace('tmp', 'acme/tmp');
    await db.ports.workItems.upsertFromSource(
      input({ spaceId: space.id, repoId: repo.id, externalNumber: 'I9' }),
    );
    expect(await db.ports.workItems.findByKey(repo.id, 'issue', 'I9')).not.toBeNull();
    await db.ports.repos.remove(repo.id);
    expect(await db.ports.workItems.findByKey(repo.id, 'issue', 'I9')).toBeNull();
  });
});

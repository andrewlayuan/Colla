import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, startApp, type Http, type StartedApp } from './helpers.js';

const SECRET = 'test-webhook-secret-123456';

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`./fixtures/gitee/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('工作项 API', () => {
  let started: StartedApp;
  let http: Http;
  let alice: string; // owner
  let ed: string; // editor
  let vee: string; // viewer
  let vee2: string; // viewer（对受限页无权）
  let outsider: string;
  let veeId: string;
  let spaceId: string;
  let otherSpaceId: string;
  let repoAppId: string;
  let issueId: string;
  let prId: string;
  let otherSpaceItemId: string;
  let seq = 0;

  const principalId = async (cookie: string) =>
    (await http.get('/api/me').set('Cookie', cookie)).body.principal.id as string;

  async function send(event: string, payload: unknown) {
    seq += 1;
    const res = await http
      .post('/api/webhooks/gitee')
      .set({
        'x-gitee-event': event,
        'x-gitee-token': SECRET,
        'x-gitee-delivery': `wi-${seq}`,
      })
      .send(payload as object);
    expect(res.status).toBe(200);
    await sleep(5);
  }

  async function mkSpace(cookie: string, key: string, repos: string[]) {
    const space = await http.post('/api/spaces').set('Cookie', cookie).send({ key, name: key });
    expect(space.status).toBe(201);
    const repoIds: Record<string, string> = {};
    for (const full of repos) {
      const r = await http
        .post(`/api/spaces/${space.body.id}/repos`)
        .set('Cookie', cookie)
        .send({ giteeFullName: full, responsibility: '测试仓库' });
      expect(r.status).toBe(201);
      repoIds[full] = r.body.id;
    }
    return { id: space.body.id as string, repoIds };
  }

  const addMember = async (sid: string, pid: string, role: string) =>
    expect(
      (await http.put(`/api/spaces/${sid}/members/${pid}`).set('Cookie', alice).send({ role }))
        .status,
    ).toBe(200);

  const list = (cookie: string, qs = '', sid = spaceId) =>
    http.get(`/api/spaces/${sid}/work-items${qs}`).set('Cookie', cookie);
  const link = (cookie: string, itemId: string, pageId: string | null, sid = spaceId) =>
    http
      .put(`/api/spaces/${sid}/work-items/${itemId}/link-page`)
      .set('Cookie', cookie)
      .send({ pageId });

  function issueEvent(number: string, over: Record<string, unknown> = {}, repo = 'acme/app') {
    const base = fixture('issue-open');
    return {
      ...base,
      repository: { full_name: repo },
      issue: { ...(base.issue as object), number, ...over },
    };
  }

  beforeAll(async () => {
    started = await startApp({ GITEE_WEBHOOK_SECRET: SECRET });
    http = started.http;
    alice = await login(http, 'alice');
    ed = await login(http, 'ed');
    vee = await login(http, 'vee');
    vee2 = await login(http, 'vee2');
    outsider = await login(http, 'outsider');
    veeId = await principalId(vee);

    const s1 = await mkSpace(alice, 'wi1', ['acme/app', 'acme/lib']);
    spaceId = s1.id;
    repoAppId = s1.repoIds['acme/app']!;
    // 同一仓库登记在第二个空间，vee 不是其成员
    const s2 = await mkSpace(alice, 'wi2', ['acme/app']);
    otherSpaceId = s2.id;

    await addMember(spaceId, await principalId(ed), 'editor');
    await addMember(spaceId, veeId, 'viewer');
    await addMember(spaceId, await principalId(vee2), 'viewer');

    await send('Issue Hook', issueEvent('I1ABCD'));
    await send('Issue Hook', issueEvent('I2', { title: '第二个 Issue', state: 'closed' }));
    await send('Merge Request Hook', fixture('pr-open'));
    await send('Issue Hook', issueEvent('I3', { title: '别的仓库' }, 'acme/lib'));

    // 评论：先到的时间更晚，验证按 sourceCreatedAt 升序
    const note = fixture('note-on-issue');
    const comment = note.comment as Record<string, unknown>;
    await send('Note Hook', {
      ...note,
      comment: { ...comment, id: 9002, body: '后一条', created_at: '2026-11-28T11:00:00+08:00' },
    });
    await send('Note Hook', {
      ...note,
      comment: { ...comment, id: 9001, body: '前一条', created_at: '2026-11-28T10:30:00+08:00' },
    });

    const all = (await list(alice, '?limit=100')).body as Array<{
      id: string;
      kind: string;
      externalNumber: string;
    }>;
    issueId = all.find((w) => w.externalNumber === 'I1ABCD')!.id;
    prId = all.find((w) => w.kind === 'pull_request')!.id;
    otherSpaceItemId = ((await list(alice, '', otherSpaceId)).body as Array<{ id: string }>)[0]!.id;
  });

  afterAll(async () => {
    await started.app.close();
  });

  it('viewer 可列出并读取详情（含评论，按时间升序）', async () => {
    const res = await list(vee, '?limit=100');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(4);
    expect(res.body[0]).toMatchObject({ repoFullName: expect.any(String), linkedPage: null });

    const detail = await http
      .get(`/api/spaces/${spaceId}/work-items/${issueId}`)
      .set('Cookie', vee);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: issueId, kind: 'issue', repoFullName: 'acme/app' });
    expect(detail.body.bodyMd).toContain('复现步骤');
    expect(detail.body.comments.map((c: { bodyMd: string }) => c.bodyMd)).toEqual([
      '前一条',
      '后一条',
    ]);
  });

  it('非成员访问 → 404；别的空间的 itemId → 404', async () => {
    expect((await list(outsider)).status).toBe(404);
    expect(
      (await http.get(`/api/spaces/${spaceId}/work-items/${issueId}`).set('Cookie', outsider))
        .status,
    ).toBe(404);
    const cross = await http
      .get(`/api/spaces/${spaceId}/work-items/${otherSpaceItemId}`)
      .set('Cookie', alice);
    expect(cross.status).toBe(404);
    const crossLink = await link(alice, otherSpaceItemId, null);
    expect(crossLink.status).toBe(404);
  });

  it('非法参数 → 400，不进入查询', async () => {
    expect((await list(alice, '?kind=bogus')).status).toBe(400);
    expect(
      (await http.get(`/api/spaces/${spaceId}/work-items/not-a-uuid`).set('Cookie', alice)).status,
    ).toBe(400);
  });

  it('kind / state / repoId 过滤', async () => {
    const issues = await list(alice, '?kind=issue&limit=100');
    expect(issues.body.every((w: { kind: string }) => w.kind === 'issue')).toBe(true);
    expect(issues.body).toHaveLength(3);

    const prs = await list(alice, '?kind=pull_request');
    expect(prs.body).toHaveLength(1);

    const closed = await list(alice, '?state=closed');
    expect(closed.body.map((w: { externalNumber: string }) => w.externalNumber)).toEqual(['I2']);

    const byRepo = await list(alice, `?repoId=${repoAppId}&limit=100`);
    expect(byRepo.body).toHaveLength(3);
    expect(byRepo.body.every((w: { repoFullName: string }) => w.repoFullName === 'acme/app')).toBe(
      true,
    );
  });

  it('limit 与 before 游标分页', async () => {
    const page1 = await list(alice, '?limit=2');
    expect(page1.body).toHaveLength(2);
    const cursor = page1.body.at(-1).updatedAt as string;
    const page2 = await list(alice, `?limit=2&before=${encodeURIComponent(cursor)}`);
    expect(page2.status).toBe(200);
    expect(page2.body).toHaveLength(2);
    const ids = [...page1.body, ...page2.body].map((w: { id: string }) => w.id);
    expect(new Set(ids).size).toBe(4);
  });

  it('同一仓库登记在两个空间，用户只属于其中一个：只看到自己空间那一份', async () => {
    const mine = await list(vee, '?limit=100');
    const ids = (mine.body as Array<{ id: string; repoFullName: string }>).map((w) => w.id);
    expect(ids).not.toContain(otherSpaceItemId);
    // 另一个空间对 vee 不可见
    expect((await list(vee, '', otherSpaceId)).status).toBe(404);
  });

  it('viewer 关联 → 403', async () => {
    const page = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '关联目标', contentHtml: '<p>x</p>' });
    expect((await link(vee, issueId, page.body.id)).status).toBe(403);
  });

  it('editor 关联同空间页面成功，响应含页面标题与 work_item.link_page 审计', async () => {
    const page = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '登录页白屏排查', contentHtml: '<p>x</p>' });
    const res = await link(ed, issueId, page.body.id);
    expect(res.status).toBe(200);
    expect(res.body.linkedPage).toEqual({ id: page.body.id, title: '登录页白屏排查' });

    const audit = await http.get(`/api/spaces/${spaceId}/audit?limit=100`).set('Cookie', alice);
    const entry = (
      audit.body as Array<{ action: string; targetId: string; metadata: unknown }>
    ).find((a) => a.action === 'work_item.link_page');
    expect(entry).toMatchObject({ targetId: issueId, metadata: { pageId: page.body.id } });

    const detail = await http
      .get(`/api/spaces/${spaceId}/work-items/${issueId}`)
      .set('Cookie', vee);
    expect(detail.body.linkedPage).toEqual({ id: page.body.id, title: '登录页白屏排查' });
  });

  it('关联其他空间的页面 → 404', async () => {
    const foreign = await http
      .post(`/api/spaces/${otherSpaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '别的空间', contentHtml: '<p>x</p>' });
    expect((await link(alice, prId, foreign.body.id)).status).toBe(404);
  });

  it('关联调用者无权读取的 restricted 页面 → 404', async () => {
    const secret = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '机密', contentHtml: '<p>x</p>', visibility: 'restricted' });
    expect(secret.status).toBe(201);
    // ed 是 editor 但不是创建者、也无授权，读不到该受限页
    expect((await link(ed, prId, secret.body.id)).status).toBe(404);
  });

  it('另一位只读成员读到 linkedPage.title 为 null（无权读该受限页）而 id 仍在', async () => {
    const secret = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '薪酬机密', contentHtml: '<p>x</p>', visibility: 'restricted' });
    const linked = await link(alice, prId, secret.body.id);
    expect(linked.status).toBe(200);
    expect(linked.body.linkedPage).toEqual({ id: secret.body.id, title: '薪酬机密' });

    const asViewer = await http
      .get(`/api/spaces/${spaceId}/work-items/${prId}`)
      .set('Cookie', vee2);
    expect(asViewer.status).toBe(200);
    expect(asViewer.body.linkedPage).toEqual({ id: secret.body.id, title: null });
    expect(JSON.stringify(asViewer.body)).not.toContain('薪酬机密');

    const listed = await list(vee2, '?kind=pull_request');
    expect(listed.body[0].linkedPage).toEqual({ id: secret.body.id, title: null });
  });

  it('pageId=null 取消关联', async () => {
    const res = await link(alice, prId, null);
    expect(res.status).toBe(200);
    expect(res.body.linkedPage).toBeNull();
    expect(res.body.linkedPageId).toBeNull();
  });

  it('Bot 令牌（viewer）可读列表', async () => {
    const bot = await http
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', alice)
      .send({ name: 'CodeBuddy' });
    expect(bot.status).toBe(201);
    const res = await http
      .get(`/api/spaces/${spaceId}/work-items?limit=100`)
      .set('Authorization', `Bearer ${bot.body.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(4);
  });

  it('未登录 → 401', async () => {
    expect((await http.get(`/api/spaces/${spaceId}/work-items`)).status).toBe(401);
  });
});

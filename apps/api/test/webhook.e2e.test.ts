import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeGiteeSign } from '../src/webhook/verify.js';
import { login, startApp, type Http, type StartedApp } from './helpers.js';

const SECRET = 'test-webhook-secret-123456';
const EVENT_HEADER = 'x-gitee-event';
const TOKEN_HEADER = 'x-gitee-token';

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`./fixtures/gitee/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

async function createSpaceWithRepo(
  http: Http,
  cookie: string,
  key: string,
  fullName = 'acme/app',
): Promise<string> {
  const space = await http.post('/api/spaces').set('Cookie', cookie).send({ key, name: key });
  expect(space.status).toBe(201);
  const repo = await http
    .post(`/api/spaces/${space.body.id}/repos`)
    .set('Cookie', cookie)
    .send({ giteeFullName: fullName, responsibility: 'Webhook 测试仓库' });
  expect(repo.status).toBe(201);
  return space.body.id as string;
}

async function auditActions(http: Http, cookie: string, spaceId: string): Promise<string[]> {
  const res = await http.get(`/api/spaces/${spaceId}/audit?limit=100`).set('Cookie', cookie);
  expect(res.status).toBe(200);
  return (res.body as Array<{ action: string }>).map((a) => a.action);
}

describe('POST /api/webhooks/gitee（token 模式）', () => {
  let started: StartedApp;
  let http: Http;
  let cookie: string;
  let spaceId: string;
  let seq = 0;

  const post = (headers: Record<string, string>, body: unknown) =>
    http
      .post('/api/webhooks/gitee')
      .set(headers)
      .send(body as object);
  const good = (extra: Record<string, string> = {}) => ({
    [EVENT_HEADER]: 'Issue Hook',
    [TOKEN_HEADER]: SECRET,
    'x-gitee-delivery': `e2e-${(seq += 1)}`,
    ...extra,
  });

  beforeAll(async () => {
    started = await startApp({ GITEE_WEBHOOK_SECRET: SECRET });
    http = started.http;
    cookie = await login(http, 'alice');
    spaceId = await createSpaceWithRepo(http, cookie, 'wh');
  });

  afterAll(async () => {
    await started.app.close();
  });

  it('合法 Issue 事件 → 200，审计出现 webhook.work_item.upsert，工作项可经 API 查到', async () => {
    const res = await post(good(), fixture('issue-open'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(await auditActions(http, cookie, spaceId)).toContain('webhook.work_item.upsert');
    const items = await http.get(`/api/spaces/${spaceId}/work-items`).set('Cookie', cookie);
    expect(items.status).toBe(200);
    expect(items.body).toHaveLength(1);
    expect(items.body[0]).toMatchObject({ kind: 'issue', externalNumber: 'I1ABCD' });
  });

  it('错误 token → 403，审计与工作项均无新增', async () => {
    const before = await auditActions(http, cookie, spaceId);
    const res = await post(
      good({ [TOKEN_HEADER]: 'wrong-wrong-wrong-wrong' }),
      fixture('issue-open'),
    );
    expect(res.status).toBe(403);
    expect(await auditActions(http, cookie, spaceId)).toEqual(before);
  });

  it('缺 token → 403', async () => {
    const res = await http
      .post('/api/webhooks/gitee')
      .set({ [EVENT_HEADER]: 'Issue Hook' })
      .send(fixture('issue-open'));
    expect(res.status).toBe(403);
  });

  it('未登记仓库与已登记仓库返回体完全一致（均为 {"ok":true}）', async () => {
    const registered = await post(good(), fixture('issue-open'));
    const unregistered = await post(good(), {
      ...fixture('issue-open'),
      repository: { full_name: 'nobody/nothing' },
    });
    expect(unregistered.status).toBe(registered.status);
    expect(unregistered.text).toBe(registered.text);
    expect(unregistered.text).toBe('{"ok":true}');
  });

  it('签名通过但载荷结构异常 → 200 且无写入', async () => {
    const before = await auditActions(http, cookie, spaceId);
    const res = await post(good(), { garbage: [1, 2, 3] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(await auditActions(http, cookie, spaceId)).toEqual(before);
  });

  it('超过 1MB 的请求体 → 413，无写入', async () => {
    const before = await auditActions(http, cookie, spaceId);
    const res = await post(good(), { ...fixture('issue-open'), pad: 'x'.repeat(1_100_000) });
    expect(res.status).toBe(413);
    expect(await auditActions(http, cookie, spaceId)).toEqual(before);
  });

  it('不带 Cookie 与 Origin 头即可通过验签；带跨站 Origin 头的请求被现有 originCheck 拒绝为 403', async () => {
    const ok = await post(good(), fixture('issue-open'));
    expect(ok.status).toBe(200);
    // Gitee 服务端不发 Origin，所以这是预期行为；此处只记录，不改 originCheck
    const cross = await post(good({ origin: 'https://evil.example' }), fixture('issue-open'));
    expect(cross.status).toBe(403);
  });

  it('合法（验签通过）的请求不受限流影响：连续 320 个合法请求全部 200', async () => {
    const statuses = new Set<number>();
    for (let i = 0; i < 320; i += 1) {
      statuses.add((await post(good(), { garbage: i })).status);
    }
    expect([...statuses]).toEqual([200]);
  }, 60_000);

  it('超出限流 → 429（只统计验签失败；放在最后，避免影响其他用例）', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 301; i += 1) {
      const res = await post(good({ [TOKEN_HEADER]: 'bad-bad-bad-bad-bad' }), {});
      statuses.push(res.status);
    }
    expect(statuses[0]).toBe(403);
    expect(statuses.at(-1)).toBe(429);
  }, 60_000);
});

describe('POST /api/webhooks/gitee（hmac 模式）', () => {
  let started: StartedApp;
  let http: Http;
  let cookie: string;
  let spaceId: string;

  beforeAll(async () => {
    started = await startApp({ GITEE_WEBHOOK_SECRET: SECRET, GITEE_WEBHOOK_SIGN_MODE: 'hmac' });
    http = started.http;
    cookie = await login(http, 'alice');
    spaceId = await createSpaceWithRepo(http, cookie, 'wh');
  });

  afterAll(async () => {
    await started.app.close();
  });

  it('用 computeGiteeSign 生成签名的请求 → 200', async () => {
    const ts = String(Date.now());
    const res = await http
      .post('/api/webhooks/gitee')
      .set({
        [EVENT_HEADER]: 'Issue Hook',
        [TOKEN_HEADER]: computeGiteeSign(SECRET, ts),
        'x-gitee-timestamp': ts,
      })
      .send(fixture('issue-open'));
    expect(res.status).toBe(200);
    expect(await auditActions(http, cookie, spaceId)).toContain('webhook.work_item.upsert');
  });

  it('过期时间戳 → 403', async () => {
    const ts = String(Date.now() - 3_600_000);
    const res = await http
      .post('/api/webhooks/gitee')
      .set({
        [EVENT_HEADER]: 'Issue Hook',
        [TOKEN_HEADER]: computeGiteeSign(SECRET, ts),
        'x-gitee-timestamp': ts,
      })
      .send(fixture('issue-open'));
    expect(res.status).toBe(403);
  });
});

describe('POST /api/webhooks/gitee（未配置密钥）', () => {
  it('未配置密钥 → 503', async () => {
    const started = await startApp();
    try {
      const res = await started.http
        .post('/api/webhooks/gitee')
        .set({ [EVENT_HEADER]: 'Issue Hook', [TOKEN_HEADER]: SECRET })
        .send(fixture('issue-open'));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('unavailable');
    } finally {
      await started.app.close();
    }
  });
});

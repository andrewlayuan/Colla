import 'reflect-metadata';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp } from '../src/bootstrap.js';
import { loadConfig } from '../src/config.js';
import { createContainer, type Container } from '../src/container.js';
import { GiteeService } from '../src/services/gitee.service.js';
import { migrate } from '../src/persistence/migrate.js';
import pg from 'pg';

// 设置 TEST_DATABASE_URL 后，同一套用例改跑在真实 PostgreSQL 上（会清空该库的 public schema）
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

const KEY = Buffer.alloc(32, 7).toString('base64');

function baseEnv(extra: Record<string, string> = {}) {
  return {
    NODE_ENV: 'test',
    COLLA_PERSISTENCE: 'memory',
    JWT_SECRET: 'test-secret-test-secret-test-secret',
    DATA_ENCRYPTION_KEY: KEY,
    BOOTSTRAP_ADMIN_LOGINS: 'root',
    ...(TEST_DATABASE_URL
      ? { COLLA_PERSISTENCE: 'postgres', DATABASE_URL: TEST_DATABASE_URL }
      : {}),
    ...extra,
  } as NodeJS.ProcessEnv;
}

let app: NestExpressApplication;
let container: Container;
let http: ReturnType<typeof request>;

async function login(name: string): Promise<string> {
  const res = await http.post('/auth/dev-login').send({ login: name });
  expect(res.status).toBe(201);
  const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
    c.startsWith('colla_session='),
  );
  expect(cookie).toBeTruthy();
  return (cookie as string).split(';')[0] as string;
}

beforeAll(async () => {
  if (TEST_DATABASE_URL) await resetDatabase(TEST_DATABASE_URL);
  const config = loadConfig(baseEnv());
  container = createContainer(config);
  app = await createApp(container);
  await app.init();
  http = request(app.getHttpServer());
});

afterAll(async () => {
  await app.close();
});

describe('认证', () => {
  it('未登录访问受保护接口返回 401', async () => {
    const res = await http.get('/api/spaces');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthenticated');
  });

  it('伪造的会话令牌被拒绝', async () => {
    const res = await http.get('/api/me').set('Cookie', 'colla_session=abc.def');
    expect(res.status).toBe(401);
  });

  it('无效 Bearer 令牌返回 401', async () => {
    const res = await http
      .get('/api/me')
      .set('Authorization', 'Bearer colla_bot_not-a-real-token-xxxxxxxx');
    expect(res.status).toBe(401);
  });

  it('跨站 Origin 的写请求被拒绝（CSRF 兜底）', async () => {
    const res = await http.post('/auth/logout').set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
  });

  it('响应带安全头', async () => {
    const res = await http.get('/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('平台管理员', () => {
  it('能列出非成员空间并接管其管理权限，但仍记录审计', async () => {
    const ownerCookie = await login('frank');
    const space = await http
      .post('/api/spaces')
      .set('Cookie', ownerCookie)
      .send({ key: 'private-team', name: '别人的空间' });
    expect(space.status).toBe(201);

    const adminCookie = await login('root');
    const me = await http.get('/api/me').set('Cookie', adminCookie);
    expect(me.body.principal.isPlatformAdmin).toBe(true);

    const spaces = await http.get('/api/spaces').set('Cookie', adminCookie);
    const found = spaces.body.find((s: { id: string }) => s.id === space.body.id);
    expect(found).toBeTruthy();
    expect(found.role).toBe('owner');

    const audit = await http.get(`/api/spaces/${space.body.id}/audit`).set('Cookie', adminCookie);
    expect(audit.status).toBe(200);
  });

  it('普通用户仍然只看到自己的空间', async () => {
    const other = await login('grace');
    const spaces = await http.get('/api/spaces').set('Cookie', other);
    expect(spaces.body).toEqual([]);
  });
});

describe('空间 / 页面 / 权限', () => {
  let alice: string;
  let bob: string;
  let spaceId: string;
  let bobPrincipalId: string;

  beforeAll(async () => {
    alice = await login('alice');
    bob = await login('bob');
    bobPrincipalId = (await http.get('/api/me').set('Cookie', bob)).body.principal.id;
  });

  it('创建空间并带出模板页面，创建者成为 owner', async () => {
    const res = await http
      .post('/api/spaces')
      .set('Cookie', alice)
      .send({ key: 'eng', name: '研发', template: 'agent-handbook' });
    expect(res.status).toBe(201);
    spaceId = res.body.id;

    const pages = await http.get(`/api/spaces/${spaceId}/pages`).set('Cookie', alice);
    expect(pages.status).toBe(200);
    expect(pages.body.map((p: { title: string }) => p.title)).toContain('Agent 手册');
  });

  it('重复的空间标识冲突', async () => {
    const res = await http.post('/api/spaces').set('Cookie', alice).send({ key: 'eng', name: 'x' });
    expect(res.status).toBe(409);
  });

  it('非成员看不到空间，也猜不出它是否存在', async () => {
    const res = await http.get(`/api/spaces/${spaceId}`).set('Cookie', bob);
    expect(res.status).toBe(404);
    const pages = await http.get(`/api/spaces/${spaceId}/pages`).set('Cookie', bob);
    expect(pages.status).toBe(404);
  });

  it('非成员不能读取或修改其他空间的页面', async () => {
    const pages = await http.get(`/api/spaces/${spaceId}/pages`).set('Cookie', alice);
    const pageId = pages.body[0].id;
    expect((await http.get(`/api/pages/${pageId}`).set('Cookie', bob)).status).toBe(404);
    expect(
      (await http.patch(`/api/pages/${pageId}`).set('Cookie', bob).send({ title: 'hack' })).status,
    ).toBe(404);
    expect((await http.delete(`/api/pages/${pageId}`).set('Cookie', bob)).status).toBe(404);
  });

  it('参数不合法返回 400 并带字段明细', async () => {
    const res = await http
      .post('/api/spaces')
      .set('Cookie', alice)
      .send({ key: 'Bad Key', name: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
  });

  it('非法 UUID 不会进入查询', async () => {
    const res = await http.get("/api/pages/1'%20OR%20'1'='1").set('Cookie', alice);
    expect(res.status).toBe(400);
  });

  it('viewer 只能读，不能写', async () => {
    const add = await http
      .put(`/api/spaces/${spaceId}/members/${bobPrincipalId}`)
      .set('Cookie', alice)
      .send({ role: 'viewer' });
    expect(add.status).toBe(200);

    const pages = await http.get(`/api/spaces/${spaceId}/pages`).set('Cookie', bob);
    expect(pages.status).toBe(200);
    const pageId = pages.body[0].id;

    expect((await http.get(`/api/pages/${pageId}`).set('Cookie', bob)).status).toBe(200);
    expect(
      (await http.patch(`/api/pages/${pageId}`).set('Cookie', bob).send({ title: 'x' })).status,
    ).toBe(403);
    expect(
      (await http.post(`/api/spaces/${spaceId}/pages`).set('Cookie', bob).send({ title: '新页面' }))
        .status,
    ).toBe(403);
    expect((await http.get(`/api/spaces/${spaceId}/audit`).set('Cookie', bob)).status).toBe(403);
  });

  it('editor 可写但不能管成员；不能修改 owner', async () => {
    await http
      .put(`/api/spaces/${spaceId}/members/${bobPrincipalId}`)
      .set('Cookie', alice)
      .send({ role: 'editor' });
    const aliceId = (await http.get('/api/me').set('Cookie', alice)).body.principal.id;

    const create = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', bob)
      .send({ title: 'Bob 的页面' });
    expect(create.status).toBe(201);

    const manage = await http
      .put(`/api/spaces/${spaceId}/members/${aliceId}`)
      .set('Cookie', bob)
      .send({ role: 'viewer' });
    expect(manage.status).toBe(403);

    const asAdmin = await http
      .put(`/api/spaces/${spaceId}/members/${aliceId}`)
      .set('Cookie', alice)
      .send({ role: 'viewer' });
    expect(asAdmin.status).toBe(403); // owner 不可被修改
  });

  it('内容写入时做 XSS 过滤，并记录最后修改人与版本', async () => {
    const created = await http.post(`/api/spaces/${spaceId}/pages`).set('Cookie', alice).send({
      title: 'XSS 测试',
      contentHtml:
        '<p>hi</p><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">x</a>',
    });
    expect(created.status).toBe(201);
    expect(created.body.contentHtml).not.toMatch(/script|onerror|javascript:/i);

    const upd = await http.patch(`/api/pages/${created.body.id}`).set('Cookie', alice).send({
      contentHtml: '<p>v2</p><iframe src="https://evil.example"></iframe>',
      expectedVersion: 1,
    });
    expect(upd.status).toBe(200);
    expect(upd.body.version).toBe(2);
    expect(upd.body.contentHtml).toBe('<p>v2</p>');
    expect(upd.body.updatedByPrincipalId).toBeTruthy();

    const versions = await http.get(`/api/pages/${created.body.id}/versions`).set('Cookie', alice);
    expect(versions.body.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect(versions.body[0].authorType).toBe('human');
  });

  it('乐观锁：过期版本更新返回 409', async () => {
    const created = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '并发' });
    await http
      .patch(`/api/pages/${created.body.id}`)
      .set('Cookie', alice)
      .send({ title: 'a', expectedVersion: 1 });
    const stale = await http
      .patch(`/api/pages/${created.body.id}`)
      .set('Cookie', alice)
      .send({ title: 'b', expectedVersion: 1 });
    expect(stale.status).toBe(409);
  });

  it('并发保存同一版本：只有一个成功，版本号不跳号', async () => {
    const created = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '竞态' });
    const id = created.body.id;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        http
          .patch(`/api/pages/${id}`)
          .set('Cookie', alice)
          .send({ title: `w${i}`, expectedVersion: 1 }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((x) => x === 200)).toHaveLength(1);
    expect(statuses.filter((x) => x === 409)).toHaveLength(7);

    const versions = await http.get(`/api/pages/${id}/versions`).set('Cookie', alice);
    expect(versions.body.map((v: { version: number }) => v.version)).toEqual([2, 1]);
  });

  it('受限页面对空间内普通成员不可见，授权后可见；搜索不泄露', async () => {
    const created = await http.post(`/api/spaces/${spaceId}/pages`).set('Cookie', alice).send({
      title: '薪酬方案-机密',
      contentHtml: '<p>secretword</p>',
      visibility: 'restricted',
    });
    expect(created.status).toBe(201);
    const pageId = created.body.id;

    expect((await http.get(`/api/pages/${pageId}`).set('Cookie', bob)).status).toBe(404);
    const listBefore = await http.get(`/api/spaces/${spaceId}/pages`).set('Cookie', bob);
    expect(listBefore.body.some((p: { id: string }) => p.id === pageId)).toBe(false);
    const searchBefore = await http
      .get(`/api/spaces/${spaceId}/search?q=secretword`)
      .set('Cookie', bob);
    expect(searchBefore.body).toEqual([]);

    const grant = await http
      .put(`/api/pages/${pageId}/grants/${bobPrincipalId}`)
      .set('Cookie', alice)
      .send({ role: 'viewer' });
    expect(grant.status).toBe(200);
    expect((await http.get(`/api/pages/${pageId}`).set('Cookie', bob)).status).toBe(200);
    const searchAfter = await http
      .get(`/api/spaces/${spaceId}/search?q=secretword`)
      .set('Cookie', bob);
    expect(searchAfter.body).toHaveLength(1);
  });

  it('审计日志记录操作者类型，仅 admin 以上可读', async () => {
    const res = await http.get(`/api/spaces/${spaceId}/audit?limit=100`).set('Cookie', alice);
    expect(res.status).toBe(200);
    const actions = res.body.map((e: { action: string }) => e.action);
    expect(actions).toContain('space.create');
    expect(actions).toContain('page.create');
    expect(actions).toContain('page.update');
    expect(res.body.every((e: { actorType: string }) => e.actorType === 'human')).toBe(true);
  });
});

describe('Bot / MCP：只读默认，写入走建议，人确认', () => {
  let alice: string;
  let spaceId: string;
  let pageId: string;
  let botToken: string;

  beforeAll(async () => {
    alice = await login('carol');
    const space = await http
      .post('/api/spaces')
      .set('Cookie', alice)
      .send({ key: 'bots', name: 'Bot 空间' });
    spaceId = space.body.id;
    const page = await http
      .post(`/api/spaces/${spaceId}/pages`)
      .set('Cookie', alice)
      .send({ title: '设计文档', contentHtml: '<p>原文</p>' });
    pageId = page.body.id;
  });

  it('Bot 令牌只在创建时返回明文，默认 viewer', async () => {
    const res = await http
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', alice)
      .send({ name: 'CodeBuddy' });
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^colla_bot_/);
    expect(res.body.role).toBe('viewer');
    botToken = res.body.token;

    const list = await http.get(`/api/spaces/${spaceId}/bots`).set('Cookie', alice);
    expect(JSON.stringify(list.body)).not.toContain(botToken);
  });

  it('viewer Bot 能读页面与仓库地图，不能改', async () => {
    const auth = { Authorization: `Bearer ${botToken}` };
    expect((await http.get(`/api/pages/${pageId}`).set(auth)).status).toBe(200);
    expect((await http.get(`/api/spaces/${spaceId}/repo-map`).set(auth)).status).toBe(200);
    expect((await http.patch(`/api/pages/${pageId}`).set(auth).send({ title: 'x' })).status).toBe(
      403,
    );
    expect(
      (await http.post('/api/spaces').set(auth).send({ key: 'botspace', name: 'x' })).status,
    ).toBe(403);
  });

  it('editor Bot 的更新只生成建议，正文不变；人确认后才生效并标记 AI 作者', async () => {
    const created = await http
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', alice)
      .send({ name: 'Writer', role: 'editor' });
    const auth = { Authorization: `Bearer ${created.body.token}` };

    const res = await http.patch(`/api/pages/${pageId}`).set(auth).send({
      contentHtml: '<p>AI 改写</p><script>x</script>',
      changeNote: '补充背景',
    });
    expect(res.status).toBe(202);
    expect(res.body.status).toBe('pending_confirmation');
    const suggestionId = res.body.suggestion.id;

    const unchanged = await http.get(`/api/pages/${pageId}`).set('Cookie', alice);
    expect(unchanged.body.contentHtml).toBe('<p>原文</p>');
    expect(unchanged.body.version).toBe(1);

    // Bot 不能自己批准自己的建议
    expect(
      (await http.post(`/api/pages/${pageId}/suggestions/${suggestionId}/accept`).set(auth)).status,
    ).toBe(403);

    const accepted = await http
      .post(`/api/pages/${pageId}/suggestions/${suggestionId}/accept`)
      .set('Cookie', alice);
    expect(accepted.status).toBe(201);
    expect(accepted.body.page.contentHtml).toBe('<p>AI 改写</p>');
    expect(accepted.body.page.version).toBe(2);

    const versions = await http.get(`/api/pages/${pageId}/versions`).set('Cookie', alice);
    expect(versions.body[0].authorType).toBe('bot');

    const audit = await http.get(`/api/spaces/${spaceId}/audit?limit=100`).set('Cookie', alice);
    const botEntries = audit.body.filter((e: { actorType: string }) => e.actorType === 'bot');
    expect(botEntries.map((e: { action: string }) => e.action)).toContain('page.suggestion.create');
  });

  it('已处理的建议不能重复处理；基线过期的建议不能采纳', async () => {
    const created = await http
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', alice)
      .send({ name: 'Writer2', role: 'editor' });
    const auth = { Authorization: `Bearer ${created.body.token}` };

    const s = await http
      .patch(`/api/pages/${pageId}`)
      .set(auth)
      .send({ contentHtml: '<p>另一版</p>' });
    const suggestionId = s.body.suggestion.id;

    await http
      .patch(`/api/pages/${pageId}`)
      .set('Cookie', alice)
      .send({ contentHtml: '<p>人改了</p>' });
    const stale = await http
      .post(`/api/pages/${pageId}/suggestions/${suggestionId}/accept`)
      .set('Cookie', alice);
    expect(stale.status).toBe(409);

    const rejected = await http
      .post(`/api/pages/${pageId}/suggestions/${suggestionId}/reject`)
      .set('Cookie', alice);
    expect(rejected.status).toBe(201);
    const again = await http
      .post(`/api/pages/${pageId}/suggestions/${suggestionId}/reject`)
      .set('Cookie', alice);
    expect(again.status).toBe(409);
  });

  it('撤销 Bot 后令牌立即失效', async () => {
    const created = await http
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', alice)
      .send({ name: 'Temp' });
    const auth = { Authorization: `Bearer ${created.body.token}` };
    expect((await http.get(`/api/pages/${pageId}`).set(auth)).status).toBe(200);

    const revoke = await http
      .post(`/api/spaces/${spaceId}/bots/${created.body.principalId}/revoke`)
      .set('Cookie', alice);
    expect(revoke.status).toBe(201);
    expect((await http.get(`/api/pages/${pageId}`).set(auth)).status).toBe(401);
  });

  it('Bot 令牌不能访问别的空间', async () => {
    const other = await http
      .post('/api/spaces')
      .set('Cookie', alice)
      .send({ key: 'other', name: '其他' });
    const auth = { Authorization: `Bearer ${botToken}` };
    expect((await http.get(`/api/spaces/${other.body.id}`).set(auth)).status).toBe(404);
  });
});

describe('仓库注册与地图', () => {
  let cookie: string;
  let spaceId: string;

  beforeAll(async () => {
    cookie = await login('dave');
    spaceId = (
      await http.post('/api/spaces').set('Cookie', cookie).send({ key: 'repos', name: '仓库' })
    ).body.id;
  });

  it('必须填写职责；批量导入给出待补充占位；同名导入幂等', async () => {
    const bad = await http
      .post(`/api/spaces/${spaceId}/repos`)
      .set('Cookie', cookie)
      .send({ giteeFullName: 'team/api' });
    expect(bad.status).toBe(400);

    const ok = await http.post(`/api/spaces/${spaceId}/repos`).set('Cookie', cookie).send({
      giteeFullName: 'team/api',
      responsibility: '对外 API 网关',
      forbidden: '不得直接改 migrations',
    });
    expect(ok.status).toBe(201);

    const batch = await http
      .post(`/api/spaces/${spaceId}/repos/import`)
      .set('Cookie', cookie)
      .send({
        repos: [{ giteeFullName: 'team/web' }, { giteeFullName: 'Team/API' }],
      });
    expect(batch.status).toBe(201);

    const list = await http.get(`/api/spaces/${spaceId}/repos`).set('Cookie', cookie);
    expect(list.body).toHaveLength(2);
    const api = list.body.find((r: { giteeFullName: string }) => r.giteeFullName === 'team/api');
    expect(api.responsibility).toBe('对外 API 网关');
    expect(api.forbidden).toBe('不得直接改 migrations');
  });

  it('仓库地图以 Markdown 输出，含职责与禁区', async () => {
    const res = await http.get(`/api/spaces/${spaceId}/repo-map`).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toContain('team/api');
    expect(res.text).toContain('对外 API 网关');
    expect(res.text).toContain('不得直接改 migrations');
  });

  it('负责人必须是空间成员', async () => {
    const res = await http.post(`/api/spaces/${spaceId}/repos`).set('Cookie', cookie).send({
      giteeFullName: 'team/ops',
      responsibility: '运维脚本',
      ownerPrincipalId: '00000000-0000-4000-8000-000000000000',
    });
    expect(res.status).toBe(400);
  });
});

describe('Gitee OAuth', () => {
  it('未配置 Gitee 时登录入口明确报错', async () => {
    const res = await http.get('/auth/gitee/start');
    expect(res.status).toBe(502);
  });

  it('回调 state 不匹配被拒绝；redirect 只允许站内路径', async () => {
    const config = loadConfig(
      baseEnv({ GITEE_CLIENT_ID: 'cid', GITEE_CLIENT_SECRET: 'secret-secret' }),
    );
    const fakeFetch = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/oauth/token')) {
        return new Response(
          JSON.stringify({
            access_token: 'tok-1234567890',
            scope: 'user_info',
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/user')) {
        return new Response(JSON.stringify({ id: 42, login: 'giteeuser', name: 'Gitee 用户' }), {
          status: 200,
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const c2 = createContainer(config, {
      gitee: new GiteeService(config.gitee!, fakeFetch),
    });
    const app2 = await createApp(c2);
    await app2.init();
    const h2 = request(app2.getHttpServer());

    const start = await h2.get('/auth/gitee/start?redirect=//evil.example');
    expect(start.status).toBe(302);
    expect(start.headers.location).toContain('/oauth/authorize');
    const cookies = start.headers['set-cookie'] as unknown as string[];
    const stateCookie = cookies.find((c) => c.startsWith('colla_oauth_state='))!;
    const state = stateCookie.split(';')[0]!.split('=')[1]!;
    expect(cookies.some((c) => c.startsWith('colla_oauth_redirect='))).toBe(false);

    const bad = await h2
      .get('/auth/gitee/callback?code=abcd1234&state=wrong')
      .set('Cookie', stateCookie.split(';')[0]!);
    expect(bad.status).toBe(403);

    const good = await h2
      .get(`/auth/gitee/callback?code=abcd1234&state=${state}`)
      .set('Cookie', stateCookie.split(';')[0]!);
    expect(good.status).toBe(302);
    expect(good.headers.location).toBe('http://localhost:3000/spaces');
    const setCookie = good.headers['set-cookie'] as unknown as string[];
    const session = setCookie.find((c) => c.startsWith('colla_session='))!;
    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Lax');

    const me = await h2.get('/api/me').set('Cookie', session.split(';')[0]!);
    expect(me.status).toBe(200);
    expect(me.body.principal.displayName).toBe('Gitee 用户');

    // Token 以密文形式落库
    const principalId = me.body.principal.id;
    const stored = await c2.db.ports.giteeTokens.get(principalId);
    expect(stored?.encryptedToken.startsWith('v1.')).toBe(true);
    expect(stored?.encryptedToken).not.toContain('tok-1234567890');
    expect(await c2.auth.loadGiteeToken(principalId)).toBe('tok-1234567890');

    await app2.close();
  });
});

describe('Gitee 仓库导入', () => {
  const seenAuth: string[] = [];
  const seenUrls: string[] = [];
  let h2: ReturnType<typeof request>;
  let app2: NestExpressApplication;
  let c2: Container;
  let giteeCookie: string;
  let spaceId: string;

  const REPOS = [
    { full_name: 'team/api', name: 'api', description: '网关', default_branch: 'master' },
    { full_name: 'team/web', name: 'web', description: null, default_branch: 'main' },
  ];

  async function giteeLogin(): Promise<string> {
    const start = await h2.get('/auth/gitee/start');
    const cookies = start.headers['set-cookie'] as unknown as string[];
    const stateCookie = cookies.find((c) => c.startsWith('colla_oauth_state='))!.split(';')[0]!;
    const state = stateCookie.split('=')[1]!;
    const cb = await h2
      .get(`/auth/gitee/callback?code=abcd1234&state=${state}`)
      .set('Cookie', stateCookie);
    expect(cb.status).toBe(302);
    const setCookie = cb.headers['set-cookie'] as unknown as string[];
    return setCookie.find((c) => c.startsWith('colla_session='))!.split(';')[0]!;
  }

  beforeAll(async () => {
    const config = loadConfig(
      baseEnv({
        GITEE_CLIENT_ID: 'cid',
        GITEE_CLIENT_SECRET: 'secret-secret',
        BOOTSTRAP_ADMIN_LOGINS: 'nobody',
      }),
    );
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      seenUrls.push(u);
      const headers = new Headers(init?.headers);
      if (headers.get('authorization')) seenAuth.push(headers.get('authorization')!);
      if (u.endsWith('/oauth/token')) {
        return new Response(
          JSON.stringify({ access_token: 'tok-import-123456', scope: 'user_info projects' }),
          { status: 200 },
        );
      }
      if (u.endsWith('/user')) {
        return new Response(JSON.stringify({ id: 7, login: 'importer', name: '导入者' }), {
          status: 200,
        });
      }
      if (u.includes('/user/repos')) return new Response(JSON.stringify(REPOS), { status: 200 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    c2 = createContainer(config, { gitee: new GiteeService(config.gitee!, fakeFetch) });
    app2 = await createApp(c2);
    await app2.init();
    h2 = request(app2.getHttpServer());

    giteeCookie = await giteeLogin();
    const space = await h2
      .post('/api/spaces')
      .set('Cookie', giteeCookie)
      .send({ key: 'imp', name: '导入空间' });
    spaceId = space.body.id;
  });

  afterAll(async () => {
    await app2.close();
  });

  it('授权地址带 scope', async () => {
    const start = await h2.get('/auth/gitee/start');
    expect(start.headers.location).toContain('scope=user_info+projects');
  });

  it('用本人令牌拉取候选，令牌走 Header 不进 URL', async () => {
    const res = await h2.get(`/api/spaces/${spaceId}/gitee/repos`).set('Cookie', giteeCookie);
    expect(res.status).toBe(200);
    expect(res.body.repos.map((r: { fullName: string }) => r.fullName)).toEqual([
      'team/api',
      'team/web',
    ]);
    expect(res.body.repos.every((r: { registered: boolean }) => r.registered === false)).toBe(true);
    expect(res.body.repos[0].defaultBranch).toBe('master');
    expect(seenAuth).toContain('token tok-import-123456');
    expect(seenUrls.some((u) => u.includes('tok-import-123456'))).toBe(false);
  });

  it('导入后再拉候选，已登记的会被标注；默认分支被保留', async () => {
    const imp = await h2
      .post(`/api/spaces/${spaceId}/repos/import`)
      .set('Cookie', giteeCookie)
      .send({
        repos: [
          { giteeFullName: 'team/api', name: 'api', description: '网关', defaultBranch: 'master' },
        ],
      });
    expect(imp.status).toBe(201);
    expect(imp.body[0].defaultBranch).toBe('master');

    const res = await h2.get(`/api/spaces/${spaceId}/gitee/repos`).set('Cookie', giteeCookie);
    const byName = Object.fromEntries(
      res.body.repos.map((r: { fullName: string; registered: boolean }) => [
        r.fullName,
        r.registered,
      ]),
    );
    expect(byName).toEqual({ 'team/api': true, 'team/web': false });
  });

  it('非法分支名被拒绝', async () => {
    const res = await h2
      .post(`/api/spaces/${spaceId}/repos/import`)
      .set('Cookie', giteeCookie)
      .send({ repos: [{ giteeFullName: 'team/x', defaultBranch: 'main; rm -rf /' }] });
    expect(res.status).toBe(400);
  });

  it('没有 Gitee 授权的账号（如开发登录）得到明确提示，且不外联', async () => {
    const before = seenUrls.length;
    const devRes = await h2.post('/auth/dev-login').send({ login: 'nogitee' });
    const cookie = (devRes.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const sp = await h2
      .post('/api/spaces')
      .set('Cookie', cookie)
      .send({ key: 'nog', name: '无授权' });
    const res = await h2.get(`/api/spaces/${sp.body.id}/gitee/repos`).set('Cookie', cookie);
    expect(res.status).toBe(409);
    expect(seenUrls.length).toBe(before);
  });

  it('非成员 404；Bot 403 且不外联', async () => {
    const outsider = await h2.post('/auth/dev-login').send({ login: 'outsider' });
    const oc = (outsider.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    expect((await h2.get(`/api/spaces/${spaceId}/gitee/repos`).set('Cookie', oc)).status).toBe(404);

    const bot = await h2
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', giteeCookie)
      .send({ name: 'importer-bot', role: 'editor' });
    const before = seenUrls.length;
    const res = await h2
      .get(`/api/spaces/${spaceId}/gitee/repos`)
      .set('Authorization', `Bearer ${bot.body.token}`);
    expect(res.status).toBe(403);
    expect(seenUrls.length).toBe(before);
  });

  it('只读成员不能导入', async () => {
    const viewer = await h2.post('/auth/dev-login').send({ login: 'viewer1' });
    const vc = (viewer.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const vid = (await h2.get('/api/me').set('Cookie', vc)).body.principal.id;
    await h2
      .put(`/api/spaces/${spaceId}/members/${vid}`)
      .set('Cookie', giteeCookie)
      .send({ role: 'viewer' });
    expect((await h2.get(`/api/spaces/${spaceId}/gitee/repos`).set('Cookie', vc)).status).toBe(403);
  });
});

import 'reflect-metadata';
import { HocuspocusProvider } from '@hocuspocus/provider';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import pg from 'pg';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { yDocToHtml } from '@colla/editor/server';
import { createApp } from '../src/bootstrap.js';
import { startCollab } from '../src/collab/bootstrap.js';
import { loadConfig } from '../src/config.js';
import { createContainer, type Container } from '../src/container.js';
import { migrate } from '../src/persistence/migrate.js';

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const KEY = Buffer.alloc(32, 5).toString('base64');

let app: NestExpressApplication;
let container: Container;
let http: ReturnType<typeof request>;
let wsUrl: string;
let stopCollab: { close(): Promise<void> };

const providers: HocuspocusProvider[] = [];

async function resetDatabase(url: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await pool.end();
  }
  await migrate(url);
}

async function waitFor<T>(fn: () => T | Promise<T>, ms = 5000, label = 'condition'): Promise<T> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < ms) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`等待超时：${label}${last ? `（${String(last)}）` : ''}`);
}

async function login(name: string): Promise<{ cookie: string; sessionToken: string; id: string }> {
  const res = await http.post('/auth/dev-login').send({ login: name });
  expect(res.status).toBe(201);
  const raw = (res.headers['set-cookie'] as unknown as string[])
    .find((c) => c.startsWith('colla_session='))!
    .split(';')[0]!;
  return { cookie: raw, sessionToken: raw.split('=')[1]!, id: res.body.principal.id };
}

interface Client {
  provider: HocuspocusProvider;
  doc: Y.Doc;
  scope: Promise<'read-write' | 'readonly'>;
  failed: Promise<string>;
}

function connect(name: string, token: string): Client {
  const doc = new Y.Doc();
  let resolveScope!: (v: 'read-write' | 'readonly') => void;
  let resolveFailed!: (v: string) => void;
  const scope = new Promise<'read-write' | 'readonly'>((r) => (resolveScope = r));
  const failed = new Promise<string>((r) => (resolveFailed = r));
  const provider = new HocuspocusProvider({
    url: wsUrl,
    name,
    document: doc,
    token,
    WebSocketPolyfill: WebSocket,
    // 失败后不要无限重连，免得测试结束后还在打服务端
    maxAttempts: 1,
    onAuthenticated: ({ scope: s }) => resolveScope(s),
    onAuthenticationFailed: ({ reason }) => resolveFailed(reason),
  });
  providers.push(provider);
  return { provider, doc, scope, failed };
}

async function tokenFor(cookie: string, pageId: string) {
  return http.post(`/api/pages/${pageId}/collab-token`).set('Cookie', cookie);
}

async function open(cookie: string, pageId: string): Promise<Client> {
  const res = await tokenFor(cookie, pageId);
  expect(res.status).toBe(201);
  return connect(res.body.documentName, res.body.token);
}

function paragraphs(doc: Y.Doc): string[] {
  return yDocToHtml(doc)
    .split(/<\/?p>/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function appendParagraph(doc: Y.Doc, text: string): void {
  const frag = doc.getXmlFragment('default');
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  frag.insert(frag.length, [p]);
}

async function closeAll(...clients: Client[]): Promise<void> {
  for (const c of clients) c.provider.destroy();
  await new Promise((r) => setTimeout(r, 150));
}

async function newSpaceWithPage(
  ownerCookie: string,
  key: string,
  html = '<p>hello</p>',
): Promise<{ spaceId: string; pageId: string }> {
  const space = await http.post('/api/spaces').set('Cookie', ownerCookie).send({ key, name: key });
  const page = await http
    .post(`/api/spaces/${space.body.id}/pages`)
    .set('Cookie', ownerCookie)
    .send({ title: '协同页', contentHtml: html });
  expect(page.status).toBe(201);
  return { spaceId: space.body.id, pageId: page.body.id };
}

beforeAll(async () => {
  if (TEST_DATABASE_URL) await resetDatabase(TEST_DATABASE_URL);
  const config = loadConfig({
    NODE_ENV: 'test',
    COLLA_PERSISTENCE: TEST_DATABASE_URL ? 'postgres' : 'memory',
    ...(TEST_DATABASE_URL ? { DATABASE_URL: TEST_DATABASE_URL } : {}),
    JWT_SECRET: 'collab-test-secret-collab-test-secret',
    DATA_ENCRYPTION_KEY: KEY,
  } as NodeJS.ProcessEnv);
  container = createContainer(config, { collabRecheckMs: 150 });
  app = await createApp(container);
  await app.listen(0, '127.0.0.1');
  stopCollab = startCollab(app.getHttpServer(), container);
  const address = app.getHttpServer().address() as { port: number };
  wsUrl = `ws://127.0.0.1:${address.port}/collab`;
  http = request(app.getHttpServer());
});

afterAll(async () => {
  for (const p of providers) p.destroy();
  await stopCollab.close();
  await app.close();
  await container.db.close();
});

describe('协同令牌', () => {
  it('未登录 401；非成员 404；Bot 403', async () => {
    const owner = await login('t-owner');
    const { spaceId, pageId } = await newSpaceWithPage(owner.cookie, 'tok-a');
    expect((await http.post(`/api/pages/${pageId}/collab-token`)).status).toBe(401);

    const stranger = await login('t-stranger');
    expect((await tokenFor(stranger.cookie, pageId)).status).toBe(404);

    const bot = await http
      .post(`/api/spaces/${spaceId}/bots`)
      .set('Cookie', owner.cookie)
      .send({ name: 'bot-x', role: 'editor' });
    const res = await http
      .post(`/api/pages/${pageId}/collab-token`)
      .set('Authorization', `Bearer ${bot.body.token}`);
    expect(bot.status).toBe(201);
    expect(res.status).toBe(403);
  });

  it('editor 得到 edit，viewer 得到 read；令牌绑定文档且很短命', async () => {
    const owner = await login('m-owner');
    const viewer = await login('m-viewer');
    const { spaceId, pageId } = await newSpaceWithPage(owner.cookie, 'tok-b');
    await http
      .put(`/api/spaces/${spaceId}/members/${viewer.id}`)
      .set('Cookie', owner.cookie)
      .send({ role: 'viewer' });

    const a = await tokenFor(owner.cookie, pageId);
    const b = await tokenFor(viewer.cookie, pageId);
    expect(a.body.mode).toBe('edit');
    expect(b.body.mode).toBe('read');
    expect(a.body.documentName).toBe(`page:${pageId}`);
    expect(a.body.url).toMatch(/^wss?:\/\/.*\/collab$/);
    expect(a.body.expiresInSeconds).toBeLessThanOrEqual(120);
  });

  it('含编辑器不支持格式的页面拒绝协同，避免内容丢失', async () => {
    const owner = await login('u-owner');
    const { pageId } = await newSpaceWithPage(
      owner.cookie,
      'tok-c',
      '<details><summary>折叠</summary><p>x</p></details>',
    );
    const res = await tokenFor(owner.cookie, pageId);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toContain('details');
  });
});

describe('实时协同', () => {
  it('两人看到同一份播种内容并实时互相同步，退出后落盘为新版本（含审计）', async () => {
    const alice = await login('c-alice');
    const bob = await login('c-bob');
    const { spaceId, pageId } = await newSpaceWithPage(alice.cookie, 'live-a');
    await http
      .put(`/api/spaces/${spaceId}/members/${bob.id}`)
      .set('Cookie', alice.cookie)
      .send({ role: 'editor' });

    const a = await open(alice.cookie, pageId);
    expect(await a.scope).toBe('read-write');
    await waitFor(() => paragraphs(a.doc).includes('hello'), 5000, 'alice 看到播种内容');

    const b = await open(bob.cookie, pageId);
    expect(await b.scope).toBe('read-write');
    await waitFor(() => paragraphs(b.doc).includes('hello'), 5000, 'bob 看到播种内容');

    appendParagraph(a.doc, 'from alice');
    await waitFor(() => paragraphs(b.doc).includes('from alice'), 5000, 'bob 收到 alice 的编辑');
    appendParagraph(b.doc, 'from bob');
    await waitFor(() => paragraphs(a.doc).includes('from bob'), 5000, 'alice 收到 bob 的编辑');

    await closeAll(a, b);

    const page = await waitFor(
      async () => {
        const r = await http.get(`/api/pages/${pageId}`).set('Cookie', alice.cookie);
        return r.body.version >= 2 ? r.body : null;
      },
      5000,
      '落盘产生新版本',
    );
    expect(page.contentHtml).toContain('from alice');
    expect(page.contentHtml).toContain('from bob');
    expect(page.updatedByPrincipalId).toBeTruthy();

    const versions = await http.get(`/api/pages/${pageId}/versions`).set('Cookie', alice.cookie);
    expect(versions.body[0].authorType).toBe('human');
    expect(versions.body[0].changeNote).toBe('协同编辑');

    const audit = await http.get(`/api/spaces/${spaceId}/audit?limit=100`).set('Cookie', alice.cookie);
    expect(
      audit.body.some(
        (e: { action: string; metadata: { collab?: boolean } }) =>
          e.action === 'page.update' && e.metadata.collab === true,
      ),
    ).toBe(true);
  });

  it('协同会话期间 REST 写入被拒绝（409），退出后恢复，并清理 Yjs 缓存', async () => {
    const owner = await login('r-owner');
    const { pageId } = await newSpaceWithPage(owner.cookie, 'live-b');
    const a = await open(owner.cookie, pageId);
    await a.scope;
    await waitFor(() => paragraphs(a.doc).includes('hello'));

    const blocked = await http
      .patch(`/api/pages/${pageId}`)
      .set('Cookie', owner.cookie)
      .send({ title: '改名' });
    expect(blocked.status).toBe(409);

    appendParagraph(a.doc, 'x');
    await closeAll(a);
    await waitFor(async () => (await container.db.ports.collab.get(pageId)) !== null, 5000, '缓存已落库');

    const ok = await waitFor(
      async () => {
        const r = await http.patch(`/api/pages/${pageId}`).set('Cookie', owner.cookie).send({
          contentHtml: '<p>rest wrote this</p>',
        });
        return r.status === 200 ? r : null;
      },
      5000,
      'REST 写入恢复',
    );
    expect(ok.body.contentHtml).toBe('<p>rest wrote this</p>');
    expect(await container.db.ports.collab.get(pageId)).toBeNull();

    // 下次协同从最新正文重新播种，而不是复活旧缓存
    const again = await open(owner.cookie, pageId);
    await again.scope;
    await waitFor(() => paragraphs(again.doc).includes('rest wrote this'), 5000, '重新播种');
    expect(paragraphs(again.doc)).not.toContain('x');
    await closeAll(again);
  });

  it('viewer 只读：写入既不会同步给别人，也不会落盘', async () => {
    const owner = await login('v-owner');
    const viewer = await login('v-viewer');
    const { spaceId, pageId } = await newSpaceWithPage(owner.cookie, 'live-c');
    await http
      .put(`/api/spaces/${spaceId}/members/${viewer.id}`)
      .set('Cookie', owner.cookie)
      .send({ role: 'viewer' });

    const a = await open(owner.cookie, pageId);
    await a.scope;
    const v = await open(viewer.cookie, pageId);
    expect(await v.scope).toBe('readonly');
    await waitFor(() => paragraphs(v.doc).includes('hello'));

    appendParagraph(v.doc, 'viewer sneaks in');
    await new Promise((r) => setTimeout(r, 600));
    expect(paragraphs(a.doc)).not.toContain('viewer sneaks in');

    await closeAll(a, v);
    await new Promise((r) => setTimeout(r, 300));
    const page = await http.get(`/api/pages/${pageId}`).set('Cookie', owner.cookie);
    expect(page.body.contentHtml).not.toContain('viewer sneaks in');
  });

  it('客户端注入的脚本节点与 javascript: 链接在落盘时被清除', async () => {
    const owner = await login('x-owner');
    const { pageId } = await newSpaceWithPage(owner.cookie, 'live-d');
    const a = await open(owner.cookie, pageId);
    await a.scope;
    await waitFor(() => paragraphs(a.doc).includes('hello'));

    const frag = a.doc.getXmlFragment('default');
    const evil = new Y.XmlElement('script');
    evil.insert(0, [new Y.XmlText('alert(1)')]);
    const p = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    p.insert(0, [text]);
    frag.insert(frag.length, [p, evil]);
    text.insert(0, 'click', { link: { href: 'javascript:alert(1)' } });
    await new Promise((r) => setTimeout(r, 300));
    await closeAll(a);
    await new Promise((r) => setTimeout(r, 500));

    const page = await http.get(`/api/pages/${pageId}`).set('Cookie', owner.cookie);
    expect(page.body.contentHtml).not.toMatch(/<script|javascript:/i);
  });

  it('在线用户名以服务端为准，客户端自报的名字被覆盖', async () => {
    const alice = await login('n-alice');
    const bob = await login('n-bob');
    const { spaceId, pageId } = await newSpaceWithPage(alice.cookie, 'live-e');
    await http
      .put(`/api/spaces/${spaceId}/members/${bob.id}`)
      .set('Cookie', alice.cookie)
      .send({ role: 'editor' });

    const a = await open(alice.cookie, pageId);
    const b = await open(bob.cookie, pageId);
    await Promise.all([a.scope, b.scope]);

    a.provider.setAwarenessField('user', {
      name: 'ROOT-ADMIN',
      color: 'red; background:url(//evil.example/x)',
    });
    const seen = await waitFor(
      () => {
        const states = [...(b.provider.awareness?.getStates().values() ?? [])] as Array<{
          user?: { name?: string };
        }>;
        const names = states.map((s) => s.user?.name).filter(Boolean);
        return names.length ? names : null;
      },
      5000,
      'bob 收到 alice 的在线状态',
    );
    expect(seen).toContain('n-alice');
    expect(seen).not.toContain('ROOT-ADMIN');
    const colors = [...(b.provider.awareness?.getStates().values() ?? [])]
      .map((st) => (st as { user?: { color?: string } }).user?.color)
      .filter(Boolean);
    expect(colors.every((c) => /^#[0-9a-f]{6}$/i.test(c!))).toBe(true);
    await closeAll(a, b);
  });
});

describe('连接认证', () => {
  it('A 页的令牌打不开 B 页', async () => {
    const owner = await login('a-owner');
    const pageA = await newSpaceWithPage(owner.cookie, 'auth-a');
    const pageB = await newSpaceWithPage(owner.cookie, 'auth-b');
    const tokenA = (await tokenFor(owner.cookie, pageA.pageId)).body.token as string;

    const c = connect(`page:${pageB.pageId}`, tokenA);
    expect(await c.failed).toBeTruthy();
    expect(c.provider.isAuthenticated).toBe(false);
  });

  it('登录会话令牌不能当协同令牌用，反之亦然', async () => {
    const owner = await login('s-owner');
    const { pageId } = await newSpaceWithPage(owner.cookie, 'auth-c');

    const c = connect(`page:${pageId}`, owner.sessionToken);
    expect(await c.failed).toBeTruthy();

    const collabToken = (await tokenFor(owner.cookie, pageId)).body.token as string;
    const asSession = await http.get('/api/me').set('Cookie', `colla_session=${collabToken}`);
    expect(asSession.status).toBe(401);
  });

  it('伪造 / 缺失令牌被拒绝；非法文档名被拒绝', async () => {
    const owner = await login('f-owner');
    const { pageId } = await newSpaceWithPage(owner.cookie, 'auth-d');
    expect(await connect(`page:${pageId}`, 'garbage.token').failed).toBeTruthy();

    const good = (await tokenFor(owner.cookie, pageId)).body.token as string;
    expect(await connect('page:../../etc/passwd', good).failed).toBeTruthy();
    expect(await connect(pageId, good).failed).toBeTruthy();
  });

  it('中途被移出空间：连接被断开，之后的写入不再生效', async () => {
    const owner = await login('k-owner');
    const bob = await login('k-bob');
    const { spaceId, pageId } = await newSpaceWithPage(owner.cookie, 'auth-e');
    await http
      .put(`/api/spaces/${spaceId}/members/${bob.id}`)
      .set('Cookie', owner.cookie)
      .send({ role: 'editor' });

    const a = await open(owner.cookie, pageId);
    const b = await open(bob.cookie, pageId);
    await Promise.all([a.scope, b.scope]);
    await waitFor(() => paragraphs(b.doc).includes('hello'));

    const removed = await http.delete(`/api/spaces/${spaceId}/members/${bob.id}`).set('Cookie', owner.cookie);
    expect(removed.status).toBe(200);

    await new Promise((r) => setTimeout(r, 300));
    // 触发一条消息，让服务端重新校验
    appendParagraph(b.doc, 'bob after removal');
    await new Promise((r) => setTimeout(r, 300));
    appendParagraph(b.doc, 'bob again');
    await new Promise((r) => setTimeout(r, 600));

    expect(paragraphs(a.doc)).not.toContain('bob again');
    await closeAll(a, b);
  });

  it('跨站 Origin 的 WebSocket 升级被拒绝（403）', async () => {
    const status = await new Promise<number>((resolve) => {
      const ws = new WebSocket(wsUrl, { headers: { origin: 'https://evil.example' } });
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => {
        ws.close();
        resolve(101);
      });
      ws.on('error', () => resolve(-1));
    });
    expect(status).toBe(403);
  });

  it('非 /collab 路径的升级请求被拒绝', async () => {
    const base = wsUrl.replace('/collab', '/other');
    const status = await new Promise<number>((resolve) => {
      const ws = new WebSocket(base);
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => {
        ws.close();
        resolve(101);
      });
      ws.on('error', () => resolve(-1));
    });
    expect(status).toBe(404);
  });
});

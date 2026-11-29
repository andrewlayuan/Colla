import 'reflect-metadata';
import pg from 'pg';
import request from 'supertest';
import { expect } from 'vitest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp } from '../src/bootstrap.js';
import { loadConfig } from '../src/config.js';
import { createContainer, type Container } from '../src/container.js';
import { migrate } from '../src/persistence/migrate.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

const KEY = Buffer.alloc(32, 7).toString('base64');

export async function resetDatabase(url: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  } finally {
    await pool.end();
  }
  await migrate(url);
}

export function baseEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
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

export type Http = ReturnType<typeof request>;

export interface StartedApp {
  app: NestExpressApplication;
  container: Container;
  http: Http;
}

/** 起一个完整的 Nest 应用（有 TEST_DATABASE_URL 时用真实 PostgreSQL，并先清库） */
export async function startApp(extraEnv: Record<string, string> = {}): Promise<StartedApp> {
  if (TEST_DATABASE_URL) await resetDatabase(TEST_DATABASE_URL);
  const container = createContainer(loadConfig(baseEnv(extraEnv)));
  const app = await createApp(container);
  await app.init();
  return { app, container, http: request(app.getHttpServer()) };
}

export async function login(http: Http, name: string): Promise<string> {
  const res = await http.post('/auth/dev-login').send({ login: name });
  expect(res.status).toBe(201);
  const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
    c.startsWith('colla_session='),
  );
  expect(cookie).toBeTruthy();
  return (cookie as string).split(';')[0] as string;
}

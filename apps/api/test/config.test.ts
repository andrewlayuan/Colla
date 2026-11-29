import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const SECRET = 'webhook-secret-0123456789';

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    COLLA_PERSISTENCE: 'memory',
    JWT_SECRET: 'test-secret-test-secret-test-secret',
    DATA_ENCRYPTION_KEY: KEY,
    ...extra,
  } as NodeJS.ProcessEnv;
}

describe('Webhook 配置', () => {
  it('未配置密钥时 webhook 为 null', () => {
    expect(loadConfig(env()).webhook).toBeNull();
  });

  it('配置后默认 signMode=token、maxSkewSeconds=300', () => {
    const { webhook } = loadConfig(env({ GITEE_WEBHOOK_SECRET: SECRET }));
    expect(webhook).toEqual({ secret: SECRET, signMode: 'token', maxSkewSeconds: 300 });
  });

  it('GITEE_WEBHOOK_SIGN_MODE=hmac 与自定义时间窗生效', () => {
    const { webhook } = loadConfig(
      env({
        GITEE_WEBHOOK_SECRET: SECRET,
        GITEE_WEBHOOK_SIGN_MODE: 'hmac',
        GITEE_WEBHOOK_MAX_SKEW_SECONDS: '60',
      }),
    );
    expect(webhook?.signMode).toBe('hmac');
    expect(webhook?.maxSkewSeconds).toBe(60);
  });

  it('GITEE_WEBHOOK_SIGN_MODE=foo 抛错', () => {
    expect(() =>
      loadConfig(env({ GITEE_WEBHOOK_SECRET: SECRET, GITEE_WEBHOOK_SIGN_MODE: 'foo' })),
    ).toThrow(/环境变量不合法/);
  });

  it('密钥短于 16 字符抛错', () => {
    expect(() => loadConfig(env({ GITEE_WEBHOOK_SECRET: 'short-secret' }))).toThrow(
      /GITEE_WEBHOOK_SECRET/,
    );
  });

  it('production 缺 GITEE_WEBHOOK_SECRET 抛错，配置后通过', () => {
    const prod = {
      NODE_ENV: 'production',
      COLLA_PERSISTENCE: 'postgres',
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
      GITEE_CLIENT_ID: 'id',
      GITEE_CLIENT_SECRET: 'secret',
    };
    expect(() => loadConfig(env(prod))).toThrow(/GITEE_WEBHOOK_SECRET/);
    expect(loadConfig(env({ ...prod, GITEE_WEBHOOK_SECRET: SECRET })).webhook).not.toBeNull();
  });
});

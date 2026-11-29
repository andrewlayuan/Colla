import { z } from 'zod';

const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((v) =>
    typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  PUBLIC_WEB_BASE_URL: z.string().url().default('http://localhost:3000'),
  PUBLIC_API_BASE_URL: z.string().url().default('http://localhost:8080'),

  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),

  /** memory 用于本地快速验证与测试；生产必须 postgres */
  COLLA_PERSISTENCE: z.enum(['postgres', 'memory']).default('postgres'),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET 至少 16 字符'),
  DATA_ENCRYPTION_KEY: z.string().min(16, 'DATA_ENCRYPTION_KEY 必须是 base64 的 32 字节'),
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).default(604800),
  COOKIE_SECURE: booleanish.default(false),
  COOKIE_DOMAIN: z.string().optional(),

  GITEE_CLIENT_ID: z.string().optional(),
  GITEE_CLIENT_SECRET: z.string().optional(),
  GITEE_REDIRECT_URI: z.string().url().default('http://localhost:8080/auth/gitee/callback'),
  /** 仅测试使用：指向 mock Gitee */
  GITEE_OAUTH_BASE: z.string().url().default('https://gitee.com'),
  GITEE_API_BASE: z.string().url().default('https://gitee.com/api/v5'),
  /** 空格分隔。Gitee 没有只读仓库 scope，列仓库需要 projects；只用于服务端，令牌加密存储 */
  GITEE_OAUTH_SCOPE: z.string().default('user_info projects'),

  /** Webhook 签名密钥：token 模式下它就是全部认证，所以至少 16 字符 */
  GITEE_WEBHOOK_SECRET: z.string().min(16, 'GITEE_WEBHOOK_SECRET 至少 16 字符').optional(),
  GITEE_WEBHOOK_SIGN_MODE: z.enum(['token', 'hmac']).default('token'),
  GITEE_WEBHOOK_MAX_SKEW_SECONDS: z.coerce.number().int().min(1).max(3600).default(300),

  ALLOW_PRIVATE_NETWORK_EGRESS: booleanish.default(false),
  BOOTSTRAP_ADMIN_LOGINS: z.string().default(''),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  webBaseUrl: string;
  apiBaseUrl: string;
  databaseUrl: string | null;
  redisUrl: string | null;
  persistence: 'postgres' | 'memory';
  jwtSecret: string;
  encryptionKey: string;
  sessionTtlSeconds: number;
  cookieSecure: boolean;
  cookieDomain: string | null;
  gitee: {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    oauthBase: string;
    apiBase: string;
    scope: string;
  } | null;
  webhook: {
    secret: string;
    signMode: 'token' | 'hmac';
    maxSkewSeconds: number;
  } | null;
  allowPrivateNetworkEgress: boolean;
  bootstrapAdminLogins: string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`环境变量不合法：${detail}`);
  }
  const e = parsed.data;
  const gitee =
    e.GITEE_CLIENT_ID && e.GITEE_CLIENT_SECRET
      ? {
          clientId: e.GITEE_CLIENT_ID,
          clientSecret: e.GITEE_CLIENT_SECRET,
          redirectUri: e.GITEE_REDIRECT_URI,
          oauthBase: e.GITEE_OAUTH_BASE.replace(/\/$/, ''),
          apiBase: e.GITEE_API_BASE.replace(/\/$/, ''),
          scope: e.GITEE_OAUTH_SCOPE.trim(),
        }
      : null;

  const webhook = e.GITEE_WEBHOOK_SECRET
    ? {
        secret: e.GITEE_WEBHOOK_SECRET,
        signMode: e.GITEE_WEBHOOK_SIGN_MODE,
        maxSkewSeconds: e.GITEE_WEBHOOK_MAX_SKEW_SECONDS,
      }
    : null;

  if (e.NODE_ENV === 'production' && e.COLLA_PERSISTENCE === 'memory') {
    throw new Error('生产环境不允许使用内存存储');
  }
  if (e.NODE_ENV === 'production' && !gitee) {
    throw new Error('生产环境必须配置 GITEE_CLIENT_ID / GITEE_CLIENT_SECRET');
  }
  if (e.NODE_ENV === 'production' && !webhook) {
    throw new Error('生产环境必须配置 GITEE_WEBHOOK_SECRET');
  }

  return {
    nodeEnv: e.NODE_ENV,
    port: e.API_PORT,
    webBaseUrl: e.PUBLIC_WEB_BASE_URL.replace(/\/$/, ''),
    apiBaseUrl: e.PUBLIC_API_BASE_URL.replace(/\/$/, ''),
    databaseUrl: e.DATABASE_URL ?? null,
    redisUrl: e.REDIS_URL ?? null,
    persistence: e.COLLA_PERSISTENCE,
    jwtSecret: e.JWT_SECRET,
    encryptionKey: e.DATA_ENCRYPTION_KEY,
    sessionTtlSeconds: e.SESSION_TTL_SECONDS,
    cookieSecure: e.COOKIE_SECURE,
    cookieDomain: e.COOKIE_DOMAIN ?? null,
    gitee,
    webhook,
    allowPrivateNetworkEgress: e.ALLOW_PRIVATE_NETWORK_EGRESS,
    bootstrapAdminLogins: e.BOOTSTRAP_ADMIN_LOGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

export const SESSION_COOKIE = 'colla_session';
export const OAUTH_STATE_COOKIE = 'colla_oauth_state';

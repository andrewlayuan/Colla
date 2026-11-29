import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export type VerifyFailure =
  | 'missing_token'
  | 'bad_token'
  | 'missing_timestamp'
  | 'stale_timestamp'
  | 'bad_signature';

export interface VerifyInput {
  mode: 'token' | 'hmac';
  secret: string;
  maxSkewSeconds: number;
  nowMs: number;
  /** X-Gitee-Token */
  token: string | undefined;
  /** X-Gitee-Timestamp：毫秒；小于 1e12 视为秒 */
  timestamp: string | undefined;
}

/**
 * Gitee「签名密钥」方式：base64(HMAC-SHA256(key=secret, msg=`${timestamp}\n${secret}`))。
 * 注意签名只绑定 timestamp 与密钥，不绑定请求体，所以时间窗与事件去重是防重放的主要手段。
 * 该算法待真实抓包确认（见计划 Task 11）。
 */
export function computeGiteeSign(secret: string, timestamp: string): string {
  return createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
}

/** 先各自做摘要再比较：不泄露长度，也不会因长度不同而抛异常 */
function safeEqual(a: string, b: string): boolean {
  const da = createHash('sha256').update(a).digest();
  const db = createHash('sha256').update(b).digest();
  return timingSafeEqual(da, db);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function timestampToMs(raw: string): number | null {
  if (!/^\d{1,16}$/.test(raw)) return null;
  const n = Number(raw);
  return n < 1e12 ? n * 1000 : n;
}

export function verifyGiteeWebhook(
  input: VerifyInput,
): { ok: true } | { ok: false; reason: VerifyFailure } {
  if (!input.token) return { ok: false, reason: 'missing_token' };

  if (input.mode === 'token') {
    return safeEqual(input.token, input.secret) ? { ok: true } : { ok: false, reason: 'bad_token' };
  }

  if (!input.timestamp) return { ok: false, reason: 'missing_timestamp' };
  const ts = timestampToMs(input.timestamp);
  if (ts === null || Math.abs(input.nowMs - ts) > input.maxSkewSeconds * 1000) {
    return { ok: false, reason: 'stale_timestamp' };
  }
  const expected = computeGiteeSign(input.secret, input.timestamp);
  // 签名在 HTTP 头里通常是 URL 编码的；两种形式都接受
  return safeEqual(input.token, expected) || safeEqual(safeDecode(input.token), expected)
    ? { ok: true }
    : { ok: false, reason: 'bad_signature' };
}

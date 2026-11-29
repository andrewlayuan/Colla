import { describe, expect, it } from 'vitest';
import { computeGiteeSign, verifyGiteeWebhook } from '../src/webhook/verify.js';

const SECRET = 'webhook-secret-0123456789';
const NOW = 1_800_000_000_000; // 毫秒

const token = (over: Partial<Parameters<typeof verifyGiteeWebhook>[0]> = {}) =>
  verifyGiteeWebhook({
    mode: 'token',
    secret: SECRET,
    maxSkewSeconds: 300,
    nowMs: NOW,
    token: SECRET,
    timestamp: undefined,
    ...over,
  });

const hmac = (over: Partial<Parameters<typeof verifyGiteeWebhook>[0]> = {}) => {
  const timestamp = over.timestamp ?? String(NOW);
  return verifyGiteeWebhook({
    mode: 'hmac',
    secret: SECRET,
    maxSkewSeconds: 300,
    nowMs: NOW,
    token: computeGiteeSign(SECRET, timestamp),
    timestamp,
    ...over,
  });
};

describe('token 模式', () => {
  it('正确 token 通过', () => {
    expect(token()).toEqual({ ok: true });
  });

  it('错误 token → bad_token', () => {
    expect(token({ token: 'x'.repeat(SECRET.length) })).toEqual({ ok: false, reason: 'bad_token' });
  });

  it('缺失 token → missing_token', () => {
    expect(token({ token: undefined })).toEqual({ ok: false, reason: 'missing_token' });
    expect(token({ token: '' })).toEqual({ ok: false, reason: 'missing_token' });
  });

  it('长度不同的 token 也不抛异常，返回 bad_token', () => {
    expect(token({ token: 'a' })).toEqual({ ok: false, reason: 'bad_token' });
    expect(token({ token: SECRET + 'extra' })).toEqual({ ok: false, reason: 'bad_token' });
  });
});

describe('hmac 模式', () => {
  it('用 computeGiteeSign 生成的签名通过', () => {
    expect(hmac()).toEqual({ ok: true });
  });

  it('URL 编码后的签名通过', () => {
    const ts = String(NOW);
    const encoded = encodeURIComponent(computeGiteeSign(SECRET, ts));
    expect(encoded).not.toBe(computeGiteeSign(SECRET, ts)); // base64 里含 +/= ，编码后必然不同
    expect(hmac({ token: encoded })).toEqual({ ok: true });
  });

  it('密钥不同 → bad_signature', () => {
    const ts = String(NOW);
    expect(hmac({ token: computeGiteeSign('another-secret-0123456789', ts) })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('签名绑定 timestamp：拿旧签名配新时间戳 → bad_signature', () => {
    const oldSign = computeGiteeSign(SECRET, String(NOW - 1000));
    expect(hmac({ token: oldSign, timestamp: String(NOW) })).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('缺 timestamp → missing_timestamp；缺 token → missing_token', () => {
    expect(hmac({ timestamp: '' })).toEqual({ ok: false, reason: 'missing_timestamp' });
    expect(
      verifyGiteeWebhook({
        mode: 'hmac',
        secret: SECRET,
        maxSkewSeconds: 300,
        nowMs: NOW,
        token: undefined,
        timestamp: String(NOW),
      }),
    ).toEqual({ ok: false, reason: 'missing_token' });
  });

  it('超出 ±300 秒 → stale_timestamp（过去与未来各一例），边界内通过', () => {
    expect(hmac({ timestamp: String(NOW - 301_000) })).toEqual({
      ok: false,
      reason: 'stale_timestamp',
    });
    expect(hmac({ timestamp: String(NOW + 301_000) })).toEqual({
      ok: false,
      reason: 'stale_timestamp',
    });
    expect(hmac({ timestamp: String(NOW - 299_000) })).toEqual({ ok: true });
  });

  it('秒级时间戳（10 位）同样按时间窗判断', () => {
    const sec = String(Math.floor(NOW / 1000));
    expect(hmac({ timestamp: sec })).toEqual({ ok: true });
    expect(hmac({ timestamp: String(Math.floor(NOW / 1000) - 400) })).toEqual({
      ok: false,
      reason: 'stale_timestamp',
    });
  });

  it('timestamp 非数字 → stale_timestamp', () => {
    expect(hmac({ timestamp: 'not-a-number' })).toEqual({ ok: false, reason: 'stale_timestamp' });
  });

  it('时间戳先于签名校验：过期的合法签名也被拒（重放）', () => {
    expect(hmac({ timestamp: String(NOW - 3_600_000) }).ok).toBe(false);
  });
});

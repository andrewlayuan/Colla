import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** 会话令牌：payload.base64url + "." + HMAC(payload) */
export interface SessionPayload {
  sub: string;
  typ: 'human' | 'bot' | 'system';
  iat: number;
  exp: number;
  ver: 1;
  /** 协同令牌专用：绑定的文档名，防止拿 A 页的令牌开 B 页 */
  aud?: string;
  /** 协同令牌专用：签发时的读写意图；连接时还会按最新权限再降级一次 */
  mode?: 'edit' | 'read';
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function randomToken(prefix: string): string {
  return `${prefix}${b64url(randomBytes(32))}`;
}

export class TokenSigner {
  constructor(private readonly secret: string) {}

  sign(
    payload: Omit<SessionPayload, 'iat' | 'exp' | 'ver'>,
    ttlSeconds: number,
    now = Date.now(),
  ): string {
    const iat = Math.floor(now / 1000);
    const body: SessionPayload = {
      ...payload,
      iat,
      exp: iat + ttlSeconds,
      ver: 1,
    };
    const encoded = b64url(Buffer.from(JSON.stringify(body), 'utf8'));
    const mac = b64url(createHmac('sha256', this.secret).update(encoded).digest());
    return `${encoded}.${mac}`;
  }

  verify(token: string, now = Date.now()): SessionPayload | null {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, mac] = parts as [string, string];
    const expected = createHmac('sha256', this.secret).update(encoded).digest();
    let given: Buffer;
    try {
      given = fromB64url(mac);
    } catch {
      return null;
    }
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    let payload: unknown;
    try {
      payload = JSON.parse(fromB64url(encoded).toString('utf8'));
    } catch {
      return null;
    }
    if (typeof payload !== 'object' || payload === null) return null;
    const p = payload as Record<string, unknown>;
    if (typeof p.sub !== 'string' || typeof p.exp !== 'number' || typeof p.iat !== 'number')
      return null;
    if (p.exp * 1000 <= now) return null;
    if (p.ver !== 1) return null;
    return p as unknown as SessionPayload;
  }
}

/** AES-256-GCM；用于 Gitee Token 等需要回读的凭据，密钥只来自环境变量 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(base64Key: string) {
    const key = Buffer.from(base64Key, 'base64');
    if (key.length !== 32) {
      throw new Error('DATA_ENCRYPTION_KEY 必须是 base64 编码的 32 字节');
    }
    this.key = key;
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${b64url(iv)}.${b64url(tag)}.${b64url(ciphertext)}`;
  }

  decrypt(payload: string): string {
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('密文格式不正确');
    const [, ivB64, tagB64, dataB64] = parts as [string, string, string, string];
    const decipher = createDecipheriv('aes-256-gcm', this.key, fromB64url(ivB64));
    decipher.setAuthTag(fromB64url(tagB64));
    return Buffer.concat([decipher.update(fromB64url(dataB64)), decipher.final()]).toString('utf8');
  }
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

import type { Principal } from '@colla/shared';
import type { Request } from 'express';

export interface AuthedRequest extends Request {
  principal?: Principal;
  authVia?: 'session' | 'token';
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function clientIp(req: Request): string | null {
  // 只有在明确配置了反代时才信任 X-Forwarded-For；默认取直连地址
  return req.socket.remoteAddress ?? null;
}

export function requestMeta(req: Request): {
  ip: string | null;
  userAgent: string | null;
} {
  return {
    ip: clientIp(req),
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
  };
}

export function principalOf(req: AuthedRequest): Principal {
  if (!req.principal) throw new Error('principal 未注入：检查 AuthGuard 是否启用');
  return req.principal;
}

/** 简易内存限流：单机够用；上多实例时换成 Redis 实现 */
export class RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  hit(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      this.sweep(now);
      return true;
    }
    if (bucket.count >= limit) return false;
    bucket.count += 1;
    return true;
  }

  private sweep(now: number): void {
    if (this.buckets.size < 5000) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}

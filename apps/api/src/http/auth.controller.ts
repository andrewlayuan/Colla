import { Body, Controller, Get, Inject, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { AppError } from '@colla/shared';
import { OAUTH_STATE_COOKIE, SESSION_COOKIE } from '../config.js';
import { CONTAINER, parse, type Container } from '../container.js';
import { constantTimeEqual, randomToken } from '../common/crypto.js';
import { AuthGuard } from '../http/auth.guard.js';
import {
  clientIp,
  principalOf,
  RateLimiter,
  requestMeta,
  type AuthedRequest,
} from '../http/http.util.js';

const REDIRECT_COOKIE = 'colla_oauth_redirect';
const limiter = new RateLimiter();

function safeRedirectPath(value: string | undefined): string | null {
  if (!value) return null;
  // 只允许站内相对路径，杜绝开放重定向
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return null;
  if (value.includes('\n') || value.includes('\r')) return null;
  return value.slice(0, 200);
}

@Controller()
export class AuthController {
  constructor(@Inject(CONTAINER) private readonly c: Container) {}

  @Get('auth/gitee/start')
  start(
    @Req() req: AuthedRequest,
    @Res() res: Response,
    @Query('redirect') redirect?: string,
  ): void {
    const ip = clientIp(req) ?? 'unknown';
    if (!limiter.hit(`start:${ip}`, 30, 60_000)) throw AppError.rateLimited();
    if (!this.c.gitee)
      throw new AppError(
        'upstream_failed',
        '尚未配置 Gitee OAuth，请设置 GITEE_CLIENT_ID / GITEE_CLIENT_SECRET',
      );

    const state = randomToken('st_');
    const base = {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: this.c.config.cookieSecure,
      path: '/',
      maxAge: 10 * 60 * 1000,
    };
    res.cookie(OAUTH_STATE_COOKIE, state, base);
    const target = safeRedirectPath(redirect);
    if (target) res.cookie(REDIRECT_COOKIE, encodeURIComponent(target), base);

    res.redirect(302, this.c.gitee.buildAuthorizeUrl(state));
  }

  @Get('auth/gitee/callback')
  async callback(
    @Req() req: AuthedRequest,
    @Res() res: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
  ): Promise<void> {
    const ip = clientIp(req) ?? 'unknown';
    if (!limiter.hit(`cb:${ip}`, 30, 60_000)) throw AppError.rateLimited();
    if (!this.c.gitee) throw new AppError('upstream_failed', '尚未配置 Gitee OAuth');

    const expectedState = readStateCookie(req);
    if (!state || !expectedState || !constantTimeEqual(state, expectedState)) {
      throw new AppError('forbidden', 'OAuth state 校验失败，请重新登录');
    }
    if (!code) throw AppError.validation('缺少授权码');
    if (!/^[A-Za-z0-9._~-]{4,200}$/.test(code)) throw AppError.validation('授权码格式不正确');

    const token = await this.c.gitee.exchangeCode(code);
    const profile = await this.c.gitee.fetchProfile(token.accessToken);
    const result = await this.c.auth.loginWithGitee(profile, requestMeta(req));
    await this.c.auth.saveGiteeToken(result.principal.id, token.accessToken, token.scope);

    res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
    const redirectTo = decodeURIComponent(readCookieValue(req, REDIRECT_COOKIE) ?? '');
    res.clearCookie(REDIRECT_COOKIE, { path: '/' });
    res.cookie(SESSION_COOKIE, result.sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.c.config.cookieSecure,
      path: '/',
      maxAge: this.c.config.sessionTtlSeconds * 1000,
      ...(this.c.config.cookieDomain ? { domain: this.c.config.cookieDomain } : {}),
    });

    const safe = safeRedirectPath(redirectTo);
    res.redirect(302, `${this.c.config.webBaseUrl}${safe ?? '/spaces'}`);
  }

  @Post('auth/logout')
  @UseGuards(AuthGuard)
  logout(@Res({ passthrough: true }) res: Response): { ok: true } {
    res.clearCookie(SESSION_COOKIE, {
      path: '/',
      ...(this.c.config.cookieDomain ? { domain: this.c.config.cookieDomain } : {}),
    });
    return { ok: true };
  }

  @Get('api/me')
  @UseGuards(AuthGuard)
  me(@Req() req: AuthedRequest) {
    return { principal: principalOf(req), authVia: req.authVia };
  }

  /** 供前端判断是否已登录 */
  @Get('api/session')
  async session(@Req() req: AuthedRequest) {
    const principal = await this.c.auth.resolveSession(readSessionCookie(req));
    return principal ? { authenticated: true, principal } : { authenticated: false };
  }

  @Post('auth/dev-login')
  async devLogin(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (this.c.config.nodeEnv === 'production') throw AppError.notFound();
    const input = parse(
      z.object({
        login: z.string().min(1).max(60),
        name: z.string().max(60).optional(),
      }),
      body,
    );
    const result = await this.c.auth.loginWithGitee(
      {
        giteeId: `dev:${input.login}`,
        login: input.login,
        name: input.name ?? input.login,
        avatarUrl: null,
        email: null,
      },
      requestMeta(req),
    );
    res.cookie(SESSION_COOKIE, result.sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.c.config.cookieSecure,
      path: '/',
      maxAge: this.c.config.sessionTtlSeconds * 1000,
    });
    return { principal: result.principal };
  }
}

function readStateCookie(req: AuthedRequest): string | null {
  return readCookieValue(req, OAUTH_STATE_COOKIE);
}

function readSessionCookie(req: AuthedRequest): string | null {
  return readCookieValue(req, SESSION_COOKIE);
}

function readCookieValue(req: AuthedRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

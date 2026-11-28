import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { AppError } from '@colla/shared';
import { SESSION_COOKIE } from '../config.js';
import { CONTAINER, type Container } from '../container.js';
import { readCookie, type AuthedRequest } from './http.util.js';

/** 解析 Cookie 会话或 Bearer 令牌，统一挂到 req.principal */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(@Inject(CONTAINER) private readonly container: Container) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const result = await this.container.auth.authenticate({
      authorization: req.headers.authorization,
      cookieToken: readCookie(req.headers.cookie, SESSION_COOKIE) ?? undefined,
    });
    if (!result) throw AppError.unauthenticated();
    req.principal = result.principal;
    req.authVia = result.via;
    return true;
  }
}

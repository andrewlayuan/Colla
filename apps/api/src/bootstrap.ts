import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded, type NextFunction, type Request, type Response } from 'express';
import { AppError } from '@colla/shared';
import { AppModule } from './app.module.js';
import type { AppConfig } from './config.js';
import type { Container } from './container.js';
import { AppErrorFilter } from './http/error.filter.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
  res.setHeader('cross-origin-resource-policy', 'same-site');
  next();
}

/** Cookie 会话的 CSRF 兜底：跨站 Origin 的写请求直接拒绝 */
function originCheck(config: AppConfig) {
  const allowed = new Set([config.webBaseUrl, config.apiBaseUrl]);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!MUTATING.has(req.method)) return next();
    const origin = req.headers.origin;
    if (!origin) return next(); // 服务端调用 / curl / MCP：靠 Bearer 令牌
    if (!allowed.has(origin)) {
      next(AppError.forbidden('请求来源不被允许'));
      return;
    }
    next();
  };
}

export async function createApp(container: Container): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(container), {
    bodyParser: false,
    logger: container.config.nodeEnv === 'test' ? false : ['error', 'warn', 'log'],
  });

  app.set('trust proxy', false);
  app.set('x-powered-by', false);
  app.use(json({ limit: '1mb' }));
  app.use(urlencoded({ extended: false, limit: '64kb' }));
  app.use(securityHeaders);
  app.use(originCheck(container.config));
  app.useGlobalFilters(new AppErrorFilter());
  app.enableShutdownHooks();
  return app;
}

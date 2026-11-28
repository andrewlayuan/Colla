import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { AppError } from '@colla/shared';

/** 统一错误出口：AppError → 结构化响应；未知异常不外泄堆栈 */
@Catch()
export class AppErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Colla');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (exception instanceof AppError) {
      res.status(exception.status).json({
        error: {
          code: exception.code,
          message: exception.message,
          ...(exception.details !== undefined ? { details: exception.details } : {}),
        },
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      res.status(status).json({
        error: {
          code: status === 404 ? 'not_found' : 'request_failed',
          message: exception.message,
        },
      });
      return;
    }

    this.logger.error(
      '未处理异常',
      exception instanceof Error ? exception.stack : String(exception),
    );
    res.status(500).json({ error: { code: 'internal', message: '服务器内部错误' } });
  }
}

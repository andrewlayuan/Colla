/** 统一错误类型：HTTP 层只按 code 映射状态码，避免把内部细节漏给调用方。 */
export type AppErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation_failed'
  | 'rate_limited'
  | 'blocked_url'
  | 'upstream_failed'
  | 'unavailable'
  | 'internal';

const STATUS: Record<AppErrorCode, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  validation_failed: 400,
  rate_limited: 429,
  blocked_url: 400,
  upstream_failed: 502,
  unavailable: 503,
  internal: 500,
};

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: AppErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }

  static unauthenticated(message = '未登录或会话已过期'): AppError {
    return new AppError('unauthenticated', message);
  }

  static forbidden(message = '没有权限执行该操作'): AppError {
    return new AppError('forbidden', message);
  }

  static notFound(message = '资源不存在'): AppError {
    return new AppError('not_found', message);
  }

  static conflict(message = '资源已存在'): AppError {
    return new AppError('conflict', message);
  }

  static validation(message = '参数不合法', details?: unknown): AppError {
    return new AppError('validation_failed', message, details);
  }

  static rateLimited(message = '请求过于频繁'): AppError {
    return new AppError('rate_limited', message);
  }

  static unavailable(message = '服务暂不可用'): AppError {
    return new AppError('unavailable', message);
  }

  static blockedUrl(message = '不允许访问该地址', reason = 'blocked'): AppError {
    return new AppError('blocked_url', message, { reason });
  }
}

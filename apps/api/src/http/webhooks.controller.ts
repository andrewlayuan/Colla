import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { AppError } from '@colla/shared';
import { CONTAINER, type Container } from '../container.js';
import { clientIp, RateLimiter, type AuthedRequest } from '../http/http.util.js';
import { verifyGiteeWebhook } from '../webhook/verify.js';

const RATE_LIMIT = 300;
const RATE_WINDOW_MS = 60_000;

function header(req: AuthedRequest, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Gitee Webhook 入口：服务端对服务端调用，不走会话 / AuthGuard，靠签名认证。
 * 验签失败一律 403 且不落库；验签通过后无论是否有可处理的内容都返回同样的 {ok:true}，
 * 避免对外泄露「哪些仓库已登记」。
 */
@Controller('api/webhooks')
export class WebhooksController {
  /** 实例级而非模块级：每个应用（容器）各有一份计数 */
  private readonly limiter = new RateLimiter();

  constructor(@Inject(CONTAINER) private readonly c: Container) {}

  @Post('gitee')
  @HttpCode(200)
  async gitee(@Req() req: AuthedRequest, @Body() body: unknown): Promise<{ ok: true }> {
    const webhook = this.c.config.webhook;
    if (!webhook) throw AppError.unavailable('Webhook 未配置');

    const verdict = verifyGiteeWebhook({
      mode: webhook.signMode,
      secret: webhook.secret,
      maxSkewSeconds: webhook.maxSkewSeconds,
      nowMs: Date.now(),
      token: header(req, 'x-gitee-token'),
      timestamp: header(req, 'x-gitee-timestamp'),
    });
    if (!verdict.ok) {
      // 只对验签失败限流：持有密钥的合法投递不会被挡；未认证洪泛只能耗尽失败配额
      // （反向代理后所有来源共用一个 IP 时，也不会挡住真实的 Gitee 投递）
      const ip = clientIp(req) ?? 'unknown';
      if (!this.limiter.hit(`gitee-fail:${ip}`, RATE_LIMIT, RATE_WINDOW_MS)) {
        throw AppError.rateLimited();
      }
      console.warn('[webhook] rejected', verdict.reason);
      throw AppError.forbidden('签名无效');
    }

    await this.c.webhooks.ingest({
      event: header(req, 'x-gitee-event'),
      deliveryId: header(req, 'x-gitee-delivery'),
      payload: body,
    });
    return { ok: true };
  }
}

import { z } from 'zod';
import { AppError } from '@colla/shared';
import type { AppConfig } from '../config.js';

const tokenResponseSchema = z.object({
  access_token: z.string().min(10),
  token_type: z.string().optional(),
  scope: z.string().optional(),
  expires_in: z.number().optional(),
  refresh_token: z.string().optional(),
});

const userResponseSchema = z.object({
  id: z.union([z.number(), z.string()]),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  avatar_url: z.string().url().nullable().optional(),
  email: z.string().nullable().optional(),
});

export interface GiteeProfile {
  giteeId: string;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  email: string | null;
}

export interface GiteeToken {
  accessToken: string;
  scope: string | null;
}

/** Gitee（gitee.com 公有云）OAuth 与 REST 客户端 */
export class GiteeService {
  constructor(
    private readonly config: NonNullable<AppConfig['gitee']>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  buildAuthorizeUrl(state: string): string {
    const url = new URL(`${this.config.oauthBase}/oauth/authorize`);
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', this.config.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    if (this.config.scope) url.searchParams.set('scope', this.config.scope);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<GiteeToken> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      redirect_uri: this.config.redirectUri,
    });

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.oauthBase}/oauth/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppError('upstream_failed', 'Gitee 授权服务暂不可用');
    }
    if (!response.ok) {
      throw new AppError('upstream_failed', `Gitee 授权失败（${response.status}）`);
    }
    const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new AppError('upstream_failed', 'Gitee 返回了无法识别的令牌响应');
    return {
      accessToken: parsed.data.access_token,
      scope: parsed.data.scope ?? null,
    };
  }

  async fetchProfile(accessToken: string): Promise<GiteeProfile> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.apiBase}/user`, {
        // 令牌走 Header，避免出现在 URL / 日志 / Referer 中
        headers: {
          authorization: `token ${accessToken}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppError('upstream_failed', 'Gitee API 暂不可用');
    }
    if (!response.ok) {
      throw new AppError('upstream_failed', `获取 Gitee 用户失败（${response.status}）`);
    }
    const parsed = userResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new AppError('upstream_failed', 'Gitee 用户信息格式不正确');
    const u = parsed.data;
    return {
      giteeId: String(u.id),
      login: u.login,
      name: u.name ?? null,
      avatarUrl: u.avatar_url ?? null,
      email: u.email ?? null,
    };
  }

  /** 拉取当前用户可访问的仓库（批量导入用） */
  async listRepos(
    accessToken: string,
    page = 1,
    perPage = 50,
  ): Promise<
    Array<{
      fullName: string;
      name: string;
      description: string | null;
      defaultBranch: string;
    }>
  > {
    const url = new URL(`${this.config.apiBase}/user/repos`);
    url.searchParams.set('sort', 'updated');
    url.searchParams.set('page', String(page));
    url.searchParams.set('per_page', String(Math.min(perPage, 100)));

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: {
          authorization: `token ${accessToken}`,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppError('upstream_failed', 'Gitee API 暂不可用');
    }
    if (!response.ok)
      throw new AppError('upstream_failed', `获取仓库列表失败（${response.status}）`);

    const schema = z.array(
      z.object({
        full_name: z.string(),
        name: z.string(),
        description: z.string().nullable().optional(),
        default_branch: z.string().optional(),
      }),
    );
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new AppError('upstream_failed', '仓库列表格式不正确');
    return parsed.data.map((r) => ({
      fullName: r.full_name,
      name: r.name,
      description: r.description ?? null,
      defaultBranch: r.default_branch ?? 'main',
    }));
  }
}

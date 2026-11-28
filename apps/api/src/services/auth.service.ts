import { AppError, type Principal, type User } from '@colla/shared';
import type { AppConfig } from '../config.js';
import type { Db } from '../persistence/ports.js';
import { appendAudit } from './audit.service.js';
import { SecretBox, sha256Hex, TokenSigner } from '../common/crypto.js';

export interface Authenticated {
  principal: Principal;
  via: 'session' | 'token';
}

export interface LoginResult {
  sessionToken: string;
  expiresAt: number;
  principal: Principal;
  user: User;
}

/**
 * 认证：人类走 Gitee OAuth + 签名 Cookie；Bot / MCP 走 Bearer Token。
 * 两种方式解析出同一个 Principal，后续权限判断不区分入口。
 */
export class AuthService {
  private readonly signer: TokenSigner;
  private readonly secretBox: SecretBox;

  constructor(
    private readonly db: Db,
    private readonly config: AppConfig,
  ) {
    this.signer = new TokenSigner(config.jwtSecret);
    this.secretBox = new SecretBox(config.encryptionKey);
  }

  async loginWithGitee(
    profile: {
      giteeId: string;
      login: string;
      name: string | null;
      avatarUrl: string | null;
      email: string | null;
    },
    meta: { ip: string | null; userAgent: string | null },
  ): Promise<LoginResult> {
    const now = new Date().toISOString();
    const user = await this.db.ports.users.upsertFromGitee({
      giteeId: profile.giteeId,
      giteeLogin: profile.login,
      name: profile.name,
      avatarUrl: profile.avatarUrl,
      email: profile.email,
    });

    let principal = await this.db.ports.principals.findHumanByUserId(user.id);
    if (!principal) {
      principal = await this.db.ports.principals.create({
        id: crypto.randomUUID(),
        type: 'human',
        displayName: profile.name ?? profile.login,
        userId: user.id,
        createdAt: now,
      });
    }

    if (this.config.bootstrapAdminLogins.includes(profile.login) && !principal.isPlatformAdmin) {
      await this.db.ports.users.setPlatformAdmin(user.id, true);
      principal = { ...principal, isPlatformAdmin: true };
    }

    await this.db.ports.users.touchLogin(user.id, now);
    await this.db.tx((ports) =>
      appendAudit(ports, {
        spaceId: null,
        actor: principal,
        action: 'auth.login',
        targetType: 'user',
        targetId: user.id,
        metadata: { via: 'gitee' },
        ip: meta.ip,
        userAgent: meta.userAgent,
      }),
    );

    const sessionToken = this.issueSession(principal);
    return {
      sessionToken,
      expiresAt: Date.now() + this.config.sessionTtlSeconds * 1000,
      principal,
      user: { ...user, lastLoginAt: now },
    };
  }

  issueSession(principal: Principal): string {
    return this.signer.sign(
      { sub: principal.id, typ: principal.type },
      this.config.sessionTtlSeconds,
    );
  }

  async resolveSession(token: string | null | undefined): Promise<Principal | null> {
    if (!token) return null;
    const payload = this.signer.verify(token);
    if (!payload) return null;
    const principal = await this.db.ports.principals.findById(payload.sub);
    if (!principal) return null;
    return principal;
  }

  async resolveApiToken(rawToken: string | null | undefined): Promise<Principal | null> {
    if (!rawToken || rawToken.length < 20) return null;
    const hash = sha256Hex(rawToken);
    const found = await this.db.ports.tokens.findByHash(hash);
    if (!found || found.revokedAt) return null;
    const principal = await this.db.ports.principals.findById(found.principalId);
    if (!principal) return null;
    await this.db.ports.tokens.touchLastUsed(found.tokenId, new Date().toISOString());
    return principal;
  }

  async authenticate(headers: {
    authorization?: string | undefined;
    cookieToken?: string | undefined;
  }): Promise<Authenticated | null> {
    const bearer = headers.authorization?.startsWith('Bearer ')
      ? headers.authorization.slice(7).trim()
      : null;
    if (bearer) {
      const principal = await this.resolveApiToken(bearer);
      if (principal) return { principal, via: 'token' };
      throw AppError.unauthenticated('令牌无效或已撤销');
    }
    const principal = await this.resolveSession(headers.cookieToken);
    if (principal) return { principal, via: 'session' };
    return null;
  }

  encryptGiteeToken(token: string): string {
    return this.secretBox.encrypt(token);
  }

  decryptGiteeToken(payload: string): string {
    return this.secretBox.decrypt(payload);
  }

  async saveGiteeToken(
    principalId: string,
    accessToken: string,
    scope: string | null,
  ): Promise<void> {
    await this.db.ports.giteeTokens.put(
      principalId,
      this.encryptGiteeToken(accessToken),
      scope,
      new Date().toISOString(),
    );
  }

  async loadGiteeToken(principalId: string): Promise<string | null> {
    const stored = await this.db.ports.giteeTokens.get(principalId);
    if (!stored) return null;
    return this.decryptGiteeToken(stored.encryptedToken);
  }
}

import { AppError, type BotCreateInput, type Principal } from '@colla/shared';
import type { Db } from '../persistence/ports.js';
import { AccessService } from './access.service.js';
import { appendAudit } from './audit.service.js';
import { randomToken, sha256Hex } from '../common/crypto.js';
import type { RequestMeta } from './space.service.js';

export interface BotWithToken {
  principalId: string;
  name: string;
  role: 'viewer' | 'editor';
  /** 明文令牌只在此次响应中出现，服务端只存 sha256 */
  token: string;
  createdAt: string;
}

/** Bot / MCP 客户端：作为 Principal 加入空间，权限与人类同一套 */
export class BotService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
  ) {}

  async create(
    principal: Principal,
    spaceId: string,
    input: BotCreateInput,
    meta: RequestMeta,
  ): Promise<BotWithToken> {
    await this.access.requireSpace(principal, spaceId, 'bot.manage');
    if (principal.type !== 'human') throw AppError.forbidden('Bot 不能创建 Bot');

    const now = new Date().toISOString();
    const botId = crypto.randomUUID();
    const token = randomToken('colla_bot_');

    return this.db.tx(async (ports) => {
      await ports.principals.create({
        id: botId,
        type: 'bot',
        displayName: input.name,
        userId: null,
        createdAt: now,
      });
      await ports.members.upsert({
        spaceId,
        principalId: botId,
        role: input.role,
        createdAt: now,
      });
      await ports.tokens.create({
        id: crypto.randomUUID(),
        principalId: botId,
        name: `${input.name} 默认令牌`,
        tokenHash: sha256Hex(token),
        createdByPrincipalId: principal.id,
        createdAt: now,
      });
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'bot.create',
        targetType: 'principal',
        targetId: botId,
        metadata: { name: input.name, role: input.role },
        ...meta,
      });
      return {
        principalId: botId,
        name: input.name,
        role: input.role,
        token,
        createdAt: now,
      };
    });
  }

  async list(principal: Principal, spaceId: string) {
    await this.access.requireSpace(principal, spaceId, 'bot.manage');
    const members = await this.db.ports.members.list(spaceId);
    const bots = members.filter((m) => m.type === 'bot');
    return Promise.all(
      bots.map(async (bot) => ({
        principalId: bot.principalId,
        name: bot.displayName,
        role: bot.role,
        tokens: await this.db.ports.tokens.listForPrincipal(bot.principalId),
      })),
    );
  }

  async revoke(
    principal: Principal,
    spaceId: string,
    botPrincipalId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.access.requireSpace(principal, spaceId, 'bot.manage');
    const bot = await this.db.ports.principals.findById(botPrincipalId);
    if (!bot || bot.type !== 'bot') throw AppError.notFound('Bot 不存在');
    const member = await this.db.ports.members.get(spaceId, botPrincipalId);
    if (!member) throw AppError.notFound('Bot 不存在');

    const now = new Date().toISOString();
    await this.db.tx(async (ports) => {
      await ports.tokens.revokeByPrincipal(botPrincipalId, now);
      await ports.principals.setRevoked(botPrincipalId, now);
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'bot.revoke',
        targetType: 'principal',
        targetId: botPrincipalId,
        metadata: { name: bot.displayName },
        ...meta,
      });
    });
  }
}

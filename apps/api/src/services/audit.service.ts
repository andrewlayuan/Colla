import type { AuditAction, AuditLogEntry, Principal } from '@colla/shared';
import type { Db, RepoPorts } from '../persistence/ports.js';

export interface AuditInput {
  spaceId: string | null;
  actor: Principal;
  action: AuditAction;
  targetType: string;
  targetId: string | null;
  metadata?: Record<string, unknown>;
  ip?: string | null;
  userAgent?: string | null;
}

/**
 * 审计只追加。写入与业务变更放在同一事务里（调用方传入事务内的 ports），
 * 保证"改了但没记审计"不会发生。
 */
export async function appendAudit(ports: RepoPorts, input: AuditInput): Promise<void> {
  const entry: AuditLogEntry & { ip: string | null; userAgent: string | null } = {
    id: crypto.randomUUID(),
    spaceId: input.spaceId,
    actorPrincipalId: input.actor.id,
    actorType: input.actor.type,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata ?? {},
    createdAt: new Date().toISOString(),
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  };
  await ports.audit.append(entry);
}

export class AuditService {
  constructor(private readonly db: Db) {}

  async list(spaceId: string, options: { limit: number; before?: string }) {
    return this.db.ports.audit.list(spaceId, options);
  }
}

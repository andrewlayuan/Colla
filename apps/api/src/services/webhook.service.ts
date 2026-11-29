import { SYSTEM_WEBHOOK_PRINCIPAL_ID, type WorkItemKind } from '@colla/shared';
import type { Db, RepoPorts } from '../persistence/ports.js';
import { parseGiteeWebhook } from '../webhook/parse-gitee.js';
import { appendAudit } from './audit.service.js';

export type IngestResult = 'accepted' | 'ignored' | 'duplicate';

/** 忽略原因对运维是唯一的排障线索：只记原因与事件名（截断、去控制字符），绝不记载荷内容 */
function logIgnored(reason: string, event: string | undefined): void {
  const name = (event ?? '').replace(/[^\x20-\x7e]/g, '?').slice(0, 40);
  console.warn(`[webhook] ignored reason=${reason} event=${name}`);
}

type Parsed = ReturnType<typeof parseGiteeWebhook>;
type Actionable = Exclude<Parsed, { type: 'ignored' }>;

/**
 * Webhook 摄取：解析 → 找到登记了该仓库的（未删除）空间 → 同一事务内去重、写入、记审计。
 * 去重记录、业务写入与审计要么都在、要么都不在。
 */
export class WebhookService {
  constructor(
    private readonly db: Db,
    private readonly allowedUrlHosts: string[],
  ) {}

  async ingest(input: {
    event: string | undefined;
    deliveryId: string | undefined;
    payload: unknown;
  }): Promise<IngestResult> {
    const parsed = parseGiteeWebhook({ ...input, allowedUrlHosts: this.allowedUrlHosts });
    if (parsed.type === 'ignored') {
      logIgnored(parsed.reason, input.event);
      return 'ignored';
    }

    const repoIds = await this.resolveTargets(parsed);
    if (repoIds.length === 0) {
      logIgnored('no_registered_repo', input.event);
      return 'ignored';
    }

    const actor = await this.db.ports.principals.findById(SYSTEM_WEBHOOK_PRINCIPAL_ID);
    if (!actor) {
      throw new Error('系统 Principal 缺失：请确认 003_webhook 迁移已执行');
    }

    return this.db.tx(async (ports) => {
      const now = new Date().toISOString();
      const fresh = await ports.webhookEvents.recordIfNew({
        id: crypto.randomUUID(),
        provider: 'gitee',
        eventKey: parsed.eventKey,
        eventType: input.event ?? 'unknown',
        at: now,
      });
      if (!fresh) return 'duplicate';

      for (const target of repoIds) {
        if (parsed.type === 'work_item') {
          const { item, applied } = await ports.workItems.upsertFromSource({
            id: crypto.randomUUID(),
            spaceId: target.spaceId,
            repoId: target.repoId,
            kind: parsed.kind,
            externalNumber: parsed.externalNumber,
            title: parsed.title,
            bodyMd: parsed.bodyMd,
            state: parsed.state,
            authorLogin: parsed.authorLogin,
            htmlUrl: parsed.htmlUrl,
            sourceUpdatedAt: parsed.sourceUpdatedAt,
            now,
          });
          if (applied) {
            await appendAudit(ports, {
              spaceId: target.spaceId,
              actor,
              action: 'webhook.work_item.upsert',
              targetType: 'work_item',
              targetId: item.id,
              metadata: this.auditMeta(
                parsed.repoFullName,
                parsed.kind,
                parsed.externalNumber,
                parsed.action,
              ),
            });
          }
        } else {
          const item = await ports.workItems.findByKey(
            target.repoId,
            parsed.kind,
            parsed.externalNumber,
          );
          if (!item) continue;
          const { created } = await ports.workItemComments.addIfAbsent({
            id: crypto.randomUUID(),
            workItemId: item.id,
            externalId: parsed.externalId,
            authorLogin: parsed.authorLogin,
            bodyMd: parsed.bodyMd,
            htmlUrl: parsed.htmlUrl,
            sourceCreatedAt: parsed.sourceCreatedAt,
          });
          if (created) {
            await appendAudit(ports, {
              spaceId: target.spaceId,
              actor,
              action: 'webhook.comment.add',
              targetType: 'work_item',
              targetId: item.id,
              metadata: this.auditMeta(
                parsed.repoFullName,
                parsed.kind,
                parsed.externalNumber,
                'comment',
              ),
            });
          }
        }
      }
      return 'accepted';
    });
  }

  /**
   * 决定这次事件要写到哪些 (空间, 仓库)：空间已软删除的剔除；
   * 评论事件还要求对应工作项已存在——否则返回空、不记去重，
   * 这样工作项到达后同一条评论重发仍可入库。
   */
  private async resolveTargets(
    parsed: Actionable,
  ): Promise<Array<{ spaceId: string; repoId: string }>> {
    const { ports } = this.db;
    const regs = await ports.repos.listByFullName(parsed.repoFullName);
    const targets: Array<{ spaceId: string; repoId: string }> = [];
    for (const reg of regs) {
      const space = await ports.spaces.findById(reg.spaceId);
      if (!space) continue;
      if (
        parsed.type === 'comment' &&
        !(await this.hasItem(ports, reg.id, parsed.kind, parsed.externalNumber))
      ) {
        continue;
      }
      targets.push({ spaceId: reg.spaceId, repoId: reg.id });
    }
    return targets;
  }

  private async hasItem(
    ports: RepoPorts,
    repoId: string,
    kind: WorkItemKind,
    externalNumber: string,
  ): Promise<boolean> {
    return (await ports.workItems.findByKey(repoId, kind, externalNumber)) !== null;
  }

  private auditMeta(repo: string, kind: WorkItemKind, number: string, action: string) {
    return { repo, kind, number, action };
  }
}

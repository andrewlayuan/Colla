import type { Hocuspocus } from '@hocuspocus/server';
import { collabDocumentName } from '@colla/editor';

/**
 * 让 PageService 知道某页是否正在被协同编辑。
 * 协同会话持有页面的"实时真相"，此时 REST 写入会被拒绝，避免两条写入路径互相覆盖。
 * 单实例假设：多实例部署时需改为基于 Redis 的租约。
 */
export class CollabRegistry {
  private server: Hocuspocus | null = null;

  attach(server: Hocuspocus): void {
    this.server = server;
  }

  isActive(pageId: string): boolean {
    if (!this.server) return false;
    const name = collabDocumentName(pageId);
    // 文档在内存中（含"最后一人离开、尚未落盘"的窗口）都视为活跃
    return this.server.documents.has(name) || this.server.loadingDocuments.has(name);
  }
}

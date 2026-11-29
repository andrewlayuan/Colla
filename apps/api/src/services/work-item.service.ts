import {
  AppError,
  type Principal,
  type WorkItem,
  type WorkItemComment,
  type WorkItemListInput,
} from '@colla/shared';
import type { Db } from '../persistence/ports.js';
import { AccessService } from './access.service.js';
import { appendAudit } from './audit.service.js';
import type { RequestMeta } from './space.service.js';

export interface WorkItemView extends WorkItem {
  repoFullName: string;
  /** title 仅在调用者能读该页时给出；页面已删除时整个字段为 null */
  linkedPage: { id: string; title: string | null } | null;
}

const COMMENT_LIMIT = 200;

export class WorkItemService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
  ) {}

  async list(
    principal: Principal,
    spaceId: string,
    query: WorkItemListInput,
  ): Promise<WorkItemView[]> {
    await this.access.requireSpace(principal, spaceId, 'repo.read');
    const items = await this.db.ports.workItems.list(spaceId, {
      kind: query.kind,
      state: query.state,
      repoId: query.repoId,
      limit: query.limit,
      before: query.before,
    });
    return this.toViews(principal, spaceId, items);
  }

  async get(
    principal: Principal,
    spaceId: string,
    itemId: string,
  ): Promise<WorkItemView & { comments: WorkItemComment[] }> {
    await this.access.requireSpace(principal, spaceId, 'repo.read');
    const item = await this.requireItem(spaceId, itemId);
    const [view] = await this.toViews(principal, spaceId, [item]);
    const comments = await this.db.ports.workItemComments.listByItem(item.id, COMMENT_LIMIT);
    return { ...view!, comments };
  }

  async linkPage(
    principal: Principal,
    spaceId: string,
    itemId: string,
    pageId: string | null,
    meta: RequestMeta,
  ): Promise<WorkItemView> {
    await this.access.requireSpace(principal, spaceId, 'page.write');
    const item = await this.requireItem(spaceId, itemId);

    if (pageId) {
      const { page } = await this.access.requirePage(principal, pageId, 'page.read');
      if (page.spaceId !== spaceId) throw AppError.notFound('页面不存在');
    }

    const updated = await this.db.tx(async (ports) => {
      const next = await ports.workItems.setLinkedPage(item.id, pageId, new Date().toISOString());
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'work_item.link_page',
        targetType: 'work_item',
        targetId: item.id,
        metadata: { pageId },
        ...meta,
      });
      return next;
    });
    const [view] = await this.toViews(principal, spaceId, [updated]);
    return view!;
  }

  /** 工作项必须属于该空间，否则一律 404（不泄露别的空间有这条记录） */
  private async requireItem(spaceId: string, itemId: string): Promise<WorkItem> {
    const item = await this.db.ports.workItems.findById(itemId);
    if (!item || item.spaceId !== spaceId) throw AppError.notFound('工作项不存在');
    return item;
  }

  private async toViews(
    principal: Principal,
    spaceId: string,
    items: WorkItem[],
  ): Promise<WorkItemView[]> {
    if (items.length === 0) return [];
    const repos = await this.db.ports.repos.listBySpace(spaceId);
    const repoNames = new Map(repos.map((r) => [r.id, r.giteeFullName]));

    const pageCache = new Map<string, WorkItemView['linkedPage']>();
    const resolvePage = async (pageId: string): Promise<WorkItemView['linkedPage']> => {
      if (pageCache.has(pageId)) return pageCache.get(pageId) ?? null;
      let value: WorkItemView['linkedPage'] = null;
      const page = await this.db.ports.pages.findById(pageId);
      if (page) {
        try {
          const { page: readable } = await this.access.requirePage(principal, pageId, 'page.read');
          value = { id: pageId, title: readable.title };
        } catch (err) {
          if (!(err instanceof AppError)) throw err;
          value = { id: pageId, title: null };
        }
      }
      pageCache.set(pageId, value);
      return value;
    };

    const views: WorkItemView[] = [];
    for (const item of items) {
      views.push({
        ...item,
        repoFullName: repoNames.get(item.repoId) ?? '',
        linkedPage: item.linkedPageId ? await resolvePage(item.linkedPageId) : null,
      });
    }
    return views;
  }
}

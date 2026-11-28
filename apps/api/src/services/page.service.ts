import {
  AppError,
  canPageOn,
  effectivePageRole,
  htmlToText,
  mustSuggestInsteadOfWrite,
  sanitizeRichText,
  type Page,
  type PageCreateInput,
  type PageUpdateInput,
  type PageVersion,
  type Principal,
  type SuggestionCreateInput,
} from '@colla/shared';
import type { Db, RepoPorts } from '../persistence/ports.js';
import { AccessService } from './access.service.js';
import { appendAudit, type AuditInput } from './audit.service.js';
import type { RequestMeta } from './space.service.js';

function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || `p-${crypto.randomUUID().slice(0, 6)}`;
}

/** 协同会话占用页面时，REST 写入必须让路 */
export interface CollabGate {
  isActive(pageId: string): boolean;
}

export class PageService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly collabGate: CollabGate | null = null,
  ) {}

  private assertNotCollabActive(pageId: string): void {
    if (this.collabGate?.isActive(pageId)) {
      throw AppError.conflict('该页面正在被多人协同编辑，请在编辑器中修改，或等所有人退出后再试');
    }
  }

  private async uniqueSlug(
    ports: RepoPorts,
    spaceId: string,
    parentId: string | null,
    title: string,
  ): Promise<string> {
    const base = slugify(title);
    let candidate = base;
    let i = 1;
    while (await ports.pages.slugExists(spaceId, parentId, candidate)) {
      candidate = `${base}-${++i}`;
      if (i > 50) candidate = `${base}-${crypto.randomUUID().slice(0, 6)}`;
    }
    return candidate;
  }

  async list(principal: Principal, spaceId: string) {
    const { role: spaceRole } = await this.access.requireSpace(principal, spaceId, 'page.read');
    const pages = await this.db.ports.pages.listBySpace(spaceId);
    const isPlatformAdmin = principal.type === 'human' && principal.isPlatformAdmin;
    const canSeeAll = isPlatformAdmin || spaceRole === 'owner' || spaceRole === 'admin';

    const visible: Array<Page & { myRole: string }> = [];
    for (const page of pages) {
      if (page.visibility === 'space' || canSeeAll || page.createdByPrincipalId === principal.id) {
        visible.push({ ...page, myRole: canSeeAll ? 'owner' : spaceRole });
        continue;
      }
      const grant = await this.db.ports.grants.get(page.id, principal.id);
      if (grant) visible.push({ ...page, myRole: grant.role });
    }
    return visible;
  }

  async get(principal: Principal, pageId: string) {
    const { page, pageRole } = await this.access.requirePage(principal, pageId, 'page.read');
    return { ...page, myRole: pageRole };
  }

  async create(principal: Principal, spaceId: string, input: PageCreateInput, meta: RequestMeta) {
    await this.access.requireSpace(principal, spaceId, 'page.create');
    if (input.parentId) {
      const parent = await this.db.ports.pages.findById(input.parentId);
      if (!parent || parent.spaceId !== spaceId) throw AppError.validation('父页面不存在于该空间');
    }

    const now = new Date().toISOString();
    const pageId = crypto.randomUUID();
    const contentHtml = sanitizeRichText(input.contentHtml);

    return this.db.tx(async (ports) => {
      const slug = await this.uniqueSlug(ports, spaceId, input.parentId ?? null, input.title);
      const page = await ports.pages.create({
        id: pageId,
        spaceId,
        parentId: input.parentId ?? null,
        title: input.title,
        slug,
        contentHtml,
        visibility: input.visibility,
        sortOrder: input.sortOrder,
        version: 1,
        createdByPrincipalId: principal.id,
        createdAt: now,
        updatedAt: now,
      });
      await ports.versions.create({
        id: crypto.randomUUID(),
        pageId,
        version: 1,
        title: input.title,
        contentHtml,
        authorPrincipalId: principal.id,
        authorType: principal.type,
        changeNote: '创建页面',
        createdAt: now,
      });
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'page.create',
        targetType: 'page',
        targetId: pageId,
        metadata: { title: input.title, visibility: input.visibility },
        ...meta,
      });
      return { ...page, myRole: 'owner' };
    });
  }

  /**
   * 更新页面。Bot / AI 一律转成建议（产品硬规则），人类直接落库并产生新版本。
   */
  async update(principal: Principal, pageId: string, input: PageUpdateInput, meta: RequestMeta) {
    const { page } = await this.access.requirePage(principal, pageId, 'page.write');

    if (mustSuggestInsteadOfWrite(principal.type)) {
      const suggestion = await this.createSuggestion(
        principal,
        pageId,
        {
          title: input.title,
          contentHtml: input.contentHtml ?? page.contentHtml,
          baseVersion: page.version,
          note: input.changeNote,
        },
        meta,
      );
      return { kind: 'suggestion' as const, suggestion };
    }

    // 任何 REST 更新都会抬高版本号，与协同落盘的版本校验冲突，所以一律互斥
    this.assertNotCollabActive(pageId);

    if (input.expectedVersion && input.expectedVersion !== page.version) {
      throw AppError.conflict(`页面已被更新到 v${page.version}，请刷新后再改`);
    }
    if (input.parentId !== undefined && input.parentId !== null) {
      if (input.parentId === pageId) throw AppError.validation('页面不能作为自己的父页面');
      const parent = await this.db.ports.pages.findById(input.parentId);
      if (!parent || parent.spaceId !== page.spaceId)
        throw AppError.validation('父页面不存在于该空间');
    }

    const now = new Date().toISOString();
    const nextVersion = page.version + 1;
    const title = input.title ?? page.title;
    const contentHtml =
      input.contentHtml !== undefined ? sanitizeRichText(input.contentHtml) : page.contentHtml;

    const updated = await this.db.tx(async (ports) => {
      await ports.versions.create({
        id: crypto.randomUUID(),
        pageId,
        version: nextVersion,
        title,
        contentHtml,
        authorPrincipalId: principal.id,
        authorType: principal.type,
        changeNote: input.changeNote ?? null,
        createdAt: now,
      });
      if (input.contentHtml !== undefined) await ports.collab.delete(pageId);
      const result = await ports.pages.update(pageId, {
        title,
        contentHtml,
        parentId: input.parentId,
        visibility: input.visibility,
        version: nextVersion,
        updatedByPrincipalId: principal.id,
        updatedAt: now,
      });
      await appendAudit(ports, {
        spaceId: page.spaceId,
        actor: principal,
        action: 'page.update',
        targetType: 'page',
        targetId: pageId,
        metadata: {
          fromVersion: page.version,
          toVersion: nextVersion,
          fields: Object.keys(input).filter((k) => k !== 'expectedVersion' && k !== 'changeNote'),
        },
        ...meta,
      });
      return result;
    });

    return { kind: 'page' as const, page: updated };
  }

  async remove(principal: Principal, pageId: string, meta: RequestMeta): Promise<void> {
    const { page } = await this.access.requirePage(principal, pageId, 'page.delete');
    const now = new Date().toISOString();
    await this.db.tx(async (ports) => {
      await ports.pages.softDelete(pageId, now);
      await appendAudit(ports, {
        spaceId: page.spaceId,
        actor: principal,
        action: 'page.delete',
        targetType: 'page',
        targetId: pageId,
        metadata: { title: page.title },
        ...meta,
      });
    });
  }

  async versions(principal: Principal, pageId: string, limit = 50): Promise<PageVersion[]> {
    await this.access.requirePage(principal, pageId, 'page.read');
    return this.db.ports.versions.listByPage(pageId, Math.min(limit, 200));
  }

  async version(principal: Principal, pageId: string, version: number): Promise<PageVersion> {
    await this.access.requirePage(principal, pageId, 'page.read');
    const found = await this.db.ports.versions.findByVersion(pageId, version);
    if (!found) throw AppError.notFound('版本不存在');
    return found;
  }

  async createSuggestion(
    principal: Principal,
    pageId: string,
    input: SuggestionCreateInput,
    meta: RequestMeta,
  ) {
    const { page } = await this.access.requirePage(principal, pageId, 'page.read');
    if (input.baseVersion > page.version) {
      throw AppError.validation('baseVersion 超过当前版本');
    }
    const now = new Date().toISOString();
    return this.db.tx(async (ports) => {
      const suggestion = await ports.suggestions.create({
        id: crypto.randomUUID(),
        pageId,
        baseVersion: input.baseVersion,
        title: input.title ?? page.title,
        contentHtml: sanitizeRichText(input.contentHtml),
        note: input.note ?? null,
        authorPrincipalId: principal.id,
        authorType: principal.type,
        createdAt: now,
      });
      await appendAudit(ports, {
        spaceId: page.spaceId,
        actor: principal,
        action: 'page.suggestion.create',
        targetType: 'page',
        targetId: pageId,
        metadata: {
          suggestionId: suggestion.id,
          baseVersion: input.baseVersion,
        },
        ...meta,
      });
      return suggestion;
    });
  }

  async suggestions(principal: Principal, pageId: string) {
    await this.access.requirePage(principal, pageId, 'page.read');
    return this.db.ports.suggestions.listByPage(pageId);
  }

  async decideSuggestion(
    principal: Principal,
    pageId: string,
    suggestionId: string,
    decision: 'accept' | 'reject',
    meta: RequestMeta,
  ) {
    const { page } = await this.access.requirePage(principal, pageId, 'page.write');
    if (principal.type !== 'human') {
      throw AppError.forbidden('只有人可以确认 AI 建议');
    }
    const suggestion = await this.db.ports.suggestions.findById(suggestionId);
    if (!suggestion || suggestion.pageId !== pageId) throw AppError.notFound('建议不存在');
    if (suggestion.status !== 'pending') throw AppError.conflict('该建议已处理');

    const now = new Date().toISOString();

    if (decision === 'reject') {
      return this.db.tx(async (ports) => {
        const result = await ports.suggestions.update(suggestionId, {
          status: 'rejected',
          decidedByPrincipalId: principal.id,
          decidedAt: now,
        });
        await appendAudit(ports, {
          spaceId: page.spaceId,
          actor: principal,
          action: 'page.suggestion.reject',
          targetType: 'suggestion',
          targetId: suggestionId,
          metadata: { pageId },
          ...meta,
        });
        return result;
      });
    }

    this.assertNotCollabActive(pageId);
    if (suggestion.baseVersion !== page.version) {
      throw AppError.conflict('页面在这条建议之后已被修改，请让 AI 基于最新版本重新生成');
    }

    const nextVersion = page.version + 1;
    return this.db.tx(async (ports) => {
      await ports.versions.create({
        id: crypto.randomUUID(),
        pageId,
        version: nextVersion,
        title: suggestion.title,
        contentHtml: suggestion.contentHtml,
        authorPrincipalId: suggestion.authorPrincipalId,
        authorType: suggestion.authorType,
        changeNote: `采纳建议 ${suggestionId}`,
        createdAt: now,
      });
      await ports.collab.delete(pageId);
      const updatedPage = await ports.pages.update(pageId, {
        title: suggestion.title,
        contentHtml: suggestion.contentHtml,
        version: nextVersion,
        updatedByPrincipalId: principal.id,
        updatedAt: now,
      });
      const result = await ports.suggestions.update(suggestionId, {
        status: 'accepted',
        decidedByPrincipalId: principal.id,
        decidedAt: now,
      });
      await appendAudit(ports, {
        spaceId: page.spaceId,
        actor: principal,
        action: 'page.suggestion.accept',
        targetType: 'suggestion',
        targetId: suggestionId,
        metadata: {
          pageId,
          toVersion: nextVersion,
          authorPrincipalId: suggestion.authorPrincipalId,
        },
        ...meta,
      });
      return { suggestion: result, page: updatedPage };
    });
  }

  async search(principal: Principal, spaceId: string, query: string, limit: number) {
    await this.access.requireSpace(principal, spaceId, 'page.read');
    const hits = await this.db.ports.pages.search(spaceId, query, limit);
    // 过滤掉受限页面，避免通过搜索泄露标题
    const allowed: typeof hits = [];
    for (const hit of hits) {
      const page = await this.db.ports.pages.findById(hit.pageId);
      if (!page) continue;
      const grant = await this.db.ports.grants.get(page.id, principal.id);
      const role = effectivePageRole({
        spaceRole: (await this.db.ports.members.get(spaceId, principal.id))?.role ?? null,
        isPlatformAdmin: principal.isPlatformAdmin && principal.type === 'human',
        visibility: page.visibility,
        pageRole: grant?.role ?? null,
        isCreator: page.createdByPrincipalId === principal.id,
      });
      if (canPageOn(role, 'page.read')) allowed.push(hit);
    }
    return allowed;
  }

  async setGrant(
    principal: Principal,
    pageId: string,
    targetPrincipalId: string,
    role: 'editor' | 'viewer',
    meta: RequestMeta,
  ) {
    const { page } = await this.access.requirePage(principal, pageId, 'page.delete');
    const member = await this.db.ports.members.get(page.spaceId, targetPrincipalId);
    if (!member) throw AppError.validation('只能授权给空间成员');
    await this.db.tx(async (ports) => {
      await ports.grants.upsert({
        pageId,
        principalId: targetPrincipalId,
        role,
      });
      const audit: AuditInput = {
        spaceId: page.spaceId,
        actor: principal,
        action: 'page.update',
        targetType: 'page',
        targetId: pageId,
        metadata: { grant: { principalId: targetPrincipalId, role } },
        ...meta,
      };
      await appendAudit(ports, audit);
    });
    return this.db.ports.grants.listByPage(pageId);
  }

  /** 供 MCP / Agent 拉取页面纯文本（降低 token 消耗） */
  async plainText(principal: Principal, pageId: string) {
    const page = await this.get(principal, pageId);
    return { ...page, contentText: htmlToText(page.contentHtml) };
  }
}

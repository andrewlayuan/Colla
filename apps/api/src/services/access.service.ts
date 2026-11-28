import {
  AppError,
  canPageOn,
  canSpace,
  effectivePageRole,
  type EffectivePageRole,
  type Page,
  type PageAction,
  type Principal,
  type Space,
  type SpaceAction,
  type SpaceRole,
} from '@colla/shared';
import type { Db } from '../persistence/ports.js';

export interface SpaceAccess {
  space: Space;
  role: SpaceRole;
}

export interface PageAccess {
  page: Page;
  space: Space;
  spaceRole: SpaceRole;
  pageRole: EffectivePageRole;
}

/**
 * 唯一鉴权入口。所有涉及空间 / 页面的读写都必须过这里，
 * 避免各控制器各写一遍导致越权。
 */
export class AccessService {
  constructor(private readonly db: Db) {}

  async spaceRole(principal: Principal, spaceId: string): Promise<SpaceRole | null> {
    const membership = await this.db.ports.members.get(spaceId, principal.id);
    return membership?.role ?? null;
  }

  async requireSpace(
    principal: Principal,
    spaceId: string,
    action: SpaceAction,
  ): Promise<SpaceAccess> {
    const space = await this.db.ports.spaces.findById(spaceId);
    if (!space) throw AppError.notFound('空间不存在');
    const role = await this.spaceRole(principal, spaceId);
    if (principal.isPlatformAdmin && principal.type === 'human') {
      return { space, role: role ?? 'owner' };
    }
    if (!canSpace(role, action)) {
      throw role ? AppError.forbidden() : AppError.notFound('空间不存在');
    }
    return { space, role: role as SpaceRole };
  }

  async requirePage(principal: Principal, pageId: string, action: PageAction): Promise<PageAccess> {
    const page = await this.db.ports.pages.findById(pageId);
    if (!page) throw AppError.notFound('页面不存在');

    const space = await this.db.ports.spaces.findById(page.spaceId);
    if (!space) throw AppError.notFound('页面不存在');

    const membership = await this.db.ports.members.get(space.id, principal.id);
    const spaceRole: SpaceRole | null = membership?.role ?? null;
    const isPlatformAdmin = principal.isPlatformAdmin && principal.type === 'human';

    if (!spaceRole && !isPlatformAdmin) {
      // 不泄露"页面存在但无权访问"
      throw AppError.notFound('页面不存在');
    }

    const grant = await this.db.ports.grants.get(page.id, principal.id);
    const pageRole = effectivePageRole({
      spaceRole,
      isPlatformAdmin,
      visibility: page.visibility,
      pageRole: grant?.role ?? null,
      isCreator: page.createdByPrincipalId === principal.id,
    });

    if (!pageRole) {
      throw AppError.notFound('页面不存在');
    }
    if (!canPageOn(pageRole, action)) {
      throw AppError.forbidden('该页面对你只读');
    }
    return { page, space, spaceRole: spaceRole ?? 'owner', pageRole };
  }

  /** 成员列表 / 审计等需要 admin 以上的操作 */
  async requireSpaceAdmin(principal: Principal, spaceId: string): Promise<SpaceAccess> {
    return this.requireSpace(principal, spaceId, 'space.member.manage');
  }
}

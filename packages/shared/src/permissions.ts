import type { PageRole, PageVisibility, PrincipalType, SpaceRole } from './types.js';

/**
 * 平台共用的动作清单。新增能力时先在这里登记，再在 ROLE_ACTIONS 里给角色授权，
 * 避免"某个接口忘了校验"这类漏洞。
 */
export type SpaceAction =
  | 'space.read'
  | 'space.update'
  | 'space.delete'
  | 'space.member.manage'
  | 'page.read'
  | 'page.create'
  | 'page.write'
  | 'page.delete'
  | 'repo.read'
  | 'repo.create'
  | 'repo.update'
  | 'repo.delete'
  | 'audit.read'
  | 'bot.manage'
  | 'suggestion.create'
  | 'suggestion.decide';

export const ALL_SPACE_ACTIONS: readonly SpaceAction[] = [
  'space.read',
  'space.update',
  'space.delete',
  'space.member.manage',
  'page.read',
  'page.create',
  'page.write',
  'page.delete',
  'repo.read',
  'repo.create',
  'repo.update',
  'repo.delete',
  'audit.read',
  'bot.manage',
  'suggestion.create',
  'suggestion.decide',
];

const ADMIN_ACTIONS: readonly SpaceAction[] = ALL_SPACE_ACTIONS.filter((a) => a !== 'space.delete');

const EDITOR_ACTIONS: readonly SpaceAction[] = [
  'space.read',
  'page.read',
  'page.create',
  'page.write',
  'repo.read',
  'suggestion.create',
];

const VIEWER_ACTIONS: readonly SpaceAction[] = ['space.read', 'page.read', 'repo.read'];

/** 角色 → 允许动作。owner 拥有全部动作；admin 不能删空间/转移所有权。 */
export const ROLE_ACTIONS: Readonly<Record<SpaceRole, readonly SpaceAction[]>> = {
  owner: ALL_SPACE_ACTIONS,
  admin: ADMIN_ACTIONS,
  editor: EDITOR_ACTIONS,
  viewer: VIEWER_ACTIONS,
};

const ROLE_RANK: Readonly<Record<SpaceRole, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

export function isSpaceRole(value: unknown): value is SpaceRole {
  return typeof value === 'string' && value in ROLE_RANK;
}

export function canSpace(role: SpaceRole | null | undefined, action: SpaceAction): boolean {
  if (!role) return false;
  return ROLE_ACTIONS[role].includes(action);
}

/** 取更高的空间角色，用于"页面级授权不得降级"的场景 */
export function maxSpaceRole(a: SpaceRole | null, b: SpaceRole | null): SpaceRole | null {
  if (!a) return b;
  if (!b) return a;
  return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b;
}

export type EffectivePageRole = 'owner' | 'editor' | 'viewer' | null;

export interface PageAccessInput {
  /** 调用者在空间内的角色；非成员为 null */
  spaceRole: SpaceRole | null;
  isPlatformAdmin?: boolean;
  visibility: PageVisibility;
  /** 该调用者在这个页面上的显式授权 */
  pageRole?: PageRole | null;
  /** 页面创建者（创建者可读写自己的受限页面） */
  isCreator?: boolean;
}

/**
 * 计算页面上的有效角色。
 * - 空间 owner/admin、平台管理员：owner（完全控制，含受限页面）
 * - restricted 页面：没有显式授权就不可见，哪怕空间角色是 editor
 * - 页面级授权只能在 viewer/editor 之间提权，不能降到 admin 以下
 */
export function effectivePageRole(input: PageAccessInput): EffectivePageRole {
  const { spaceRole, isPlatformAdmin, visibility, pageRole, isCreator } = input;

  if (isPlatformAdmin) return 'owner';
  if (spaceRole === 'owner' || spaceRole === 'admin') return 'owner';
  if (!spaceRole) return null;

  if (visibility === 'restricted' && !pageRole && !isCreator) return null;

  const base: EffectivePageRole = spaceRole === 'editor' ? 'editor' : 'viewer';
  if (pageRole === 'editor') return 'editor';
  if (pageRole === 'viewer') return base === 'editor' ? 'editor' : 'viewer';
  return base;
}

export type PageAction = 'page.read' | 'page.write' | 'page.delete';

export function canPageOn(role: EffectivePageRole, action: PageAction): boolean {
  if (!role) return false;
  switch (action) {
    case 'page.read':
      return true;
    case 'page.write':
      return role === 'owner' || role === 'editor';
    case 'page.delete':
      return role === 'owner';
    default:
      return false;
  }
}

/**
 * AI / Bot 不直接写页面正文：一律生成建议，由人确认。
 * 这是产品决策，放在领域层保证任何入口都绕不过去。
 */
export function mustSuggestInsteadOfWrite(principalType: PrincipalType): boolean {
  return principalType !== 'human';
}

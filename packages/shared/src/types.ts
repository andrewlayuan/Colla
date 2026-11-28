/**
 * Colla 领域类型。人类、Bot、MCP 客户端统一抽象为 Principal，
 * 共用同一套权限与审计，避免"Agent 走旁路"。
 */

export const PRINCIPAL_TYPES = ['human', 'bot', 'system'] as const;
export type PrincipalType = (typeof PRINCIPAL_TYPES)[number];

/** 空间内角色，权限从高到低：owner > admin > editor > viewer */
export const SPACE_ROLES = ['owner', 'admin', 'editor', 'viewer'] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

/** 页面级授权只能是 editor / viewer（不能绕过空间所有者） */
export const PAGE_ROLES = ['editor', 'viewer'] as const;
export type PageRole = (typeof PAGE_ROLES)[number];

/** 页面对空间成员的可见性 */
export const PAGE_VISIBILITIES = ['space', 'restricted'] as const;
export type PageVisibility = (typeof PAGE_VISIBILITIES)[number];

export const SPACE_TEMPLATES = ['blank', 'agent-handbook', 'repo-map', 'adr', 'runbook'] as const;
export type SpaceTemplate = (typeof SPACE_TEMPLATES)[number];

export const SUGGESTION_STATUSES = ['pending', 'accepted', 'rejected'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

export interface Principal {
  id: string;
  type: PrincipalType;
  displayName: string;
  /** 人类 Principal 对应的用户；Bot 为 null */
  userId: string | null;
  isPlatformAdmin: boolean;
}

export interface User {
  id: string;
  giteeId: string;
  giteeLogin: string;
  name: string | null;
  avatarUrl: string | null;
  email: string | null;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface Space {
  id: string;
  key: string;
  name: string;
  description: string | null;
  template: SpaceTemplate;
  ownerPrincipalId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface SpaceMember {
  spaceId: string;
  principalId: string;
  role: SpaceRole;
  createdAt: string;
}

export interface Page {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  slug: string;
  /** 服务端已完成 XSS 白名单过滤的 HTML */
  contentHtml: string;
  visibility: PageVisibility;
  sortOrder: number;
  version: number;
  createdByPrincipalId: string;
  updatedByPrincipalId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface PageVersion {
  id: string;
  pageId: string;
  version: number;
  title: string;
  contentHtml: string;
  authorPrincipalId: string;
  authorType: PrincipalType;
  changeNote: string | null;
  createdAt: string;
}

export interface PageGrant {
  pageId: string;
  principalId: string;
  role: PageRole;
}

export interface RepoRegistration {
  id: string;
  spaceId: string;
  giteeFullName: string;
  name: string;
  description: string | null;
  /** 仓库在团队中的职责，必填 —— 仓库地图的核心信息 */
  responsibility: string;
  ownerPrincipalId: string | null;
  localRun: string | null;
  conventions: string | null;
  forbidden: string | null;
  defaultBranch: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AuditAction =
  | 'auth.login'
  | 'auth.logout'
  | 'space.create'
  | 'space.update'
  | 'space.delete'
  | 'space.member.add'
  | 'space.member.update'
  | 'space.member.remove'
  | 'page.create'
  | 'page.update'
  | 'page.delete'
  | 'page.suggestion.create'
  | 'page.suggestion.accept'
  | 'page.suggestion.reject'
  | 'repo.register'
  | 'repo.update'
  | 'repo.delete'
  | 'bot.create'
  | 'bot.revoke';

export interface AuditLogEntry {
  id: string;
  spaceId: string | null;
  actorPrincipalId: string;
  actorType: PrincipalType;
  action: AuditAction;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PageSuggestion {
  id: string;
  pageId: string;
  baseVersion: number;
  title: string;
  contentHtml: string;
  authorPrincipalId: string;
  authorType: PrincipalType;
  status: SuggestionStatus;
  decidedByPrincipalId: string | null;
  decidedAt: string | null;
  createdAt: string;
}

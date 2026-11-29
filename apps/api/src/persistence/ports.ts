import type {
  AuditLogEntry,
  Page,
  PageGrant,
  PageSuggestion,
  PageVersion,
  Principal,
  RepoRegistration,
  Space,
  SpaceMember,
  SpaceRole,
  User,
  WorkItem,
  WorkItemComment,
  WorkItemKind,
} from '@colla/shared';

export interface NewSpace {
  id: string;
  key: string;
  name: string;
  description: string | null;
  template: Space['template'];
  ownerPrincipalId: string;
  createdAt: string;
  updatedAt: string;
}

export interface NewPage {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  slug: string;
  contentHtml: string;
  visibility: Page['visibility'];
  sortOrder: number;
  version: number;
  createdByPrincipalId: string;
  createdAt: string;
  updatedAt: string;
}

export interface PageUpdatePatch {
  title?: string;
  contentHtml?: string;
  parentId?: string | null;
  visibility?: Page['visibility'];
  sortOrder?: number;
  version?: number;
  updatedByPrincipalId?: string;
  updatedAt?: string;
}

export interface NewVersion {
  id: string;
  pageId: string;
  version: number;
  title: string;
  contentHtml: string;
  authorPrincipalId: string;
  authorType: PageVersion['authorType'];
  changeNote: string | null;
  createdAt: string;
}

export interface NewSuggestion {
  id: string;
  pageId: string;
  baseVersion: number;
  title: string;
  contentHtml: string;
  note: string | null;
  authorPrincipalId: string;
  authorType: PageSuggestion['authorType'];
  createdAt: string;
}

export interface SearchHit {
  pageId: string;
  title: string;
  snippet: string;
  version: number;
  updatedAt: string;
}

export interface UsersRepo {
  upsertFromGitee(input: {
    giteeId: string;
    giteeLogin: string;
    name: string | null;
    avatarUrl: string | null;
    email: string | null;
  }): Promise<User>;
  findById(id: string): Promise<User | null>;
  setPlatformAdmin(id: string, flag: boolean): Promise<void>;
  touchLogin(id: string, at: string): Promise<void>;
}

export interface PrincipalsRepo {
  create(input: {
    id: string;
    type: Principal['type'];
    displayName: string;
    userId: string | null;
    isPlatformAdmin?: boolean;
    createdAt: string;
  }): Promise<Principal>;
  findById(id: string): Promise<Principal | null>;
  findHumanByUserId(userId: string): Promise<Principal | null>;
  setRevoked(id: string, at: string | null): Promise<void>;
}

export interface ApiTokensRepo {
  create(input: {
    id: string;
    principalId: string;
    name: string;
    tokenHash: string;
    createdByPrincipalId: string | null;
    createdAt: string;
  }): Promise<void>;
  findByHash(tokenHash: string): Promise<{
    tokenId: string;
    principalId: string;
    revokedAt: string | null;
  } | null>;
  listForPrincipal(principalId: string): Promise<
    Array<{
      id: string;
      name: string;
      createdAt: string;
      revokedAt: string | null;
      lastUsedAt: string | null;
    }>
  >;
  revokeByPrincipal(principalId: string, at: string): Promise<void>;
  touchLastUsed(id: string, at: string): Promise<void>;
}

export interface SpacesRepo {
  create(space: NewSpace): Promise<Space>;
  findById(id: string): Promise<Space | null>;
  findByKey(key: string): Promise<Space | null>;
  listForPrincipal(
    principalId: string,
  ): Promise<Array<Space & { role: SpaceRole; memberCount: number }>>;
  /** 平台管理员排障用：列出全部空间 */
  listAll(): Promise<Array<Space & { memberCount: number }>>;
  update(
    id: string,
    patch: { name?: string; description?: string | null; updatedAt: string },
  ): Promise<Space>;
  softDelete(id: string, at: string): Promise<void>;
}

export interface MembersRepo {
  upsert(member: SpaceMember): Promise<void>;
  get(spaceId: string, principalId: string): Promise<SpaceMember | null>;
  remove(spaceId: string, principalId: string): Promise<void>;
  list(
    spaceId: string,
  ): Promise<Array<SpaceMember & { displayName: string; type: Principal['type'] }>>;
  countOwners(spaceId: string): Promise<number>;
}

export interface PagesRepo {
  create(page: NewPage): Promise<Page>;
  findById(id: string): Promise<Page | null>;
  listBySpace(spaceId: string): Promise<Page[]>;
  update(id: string, patch: PageUpdatePatch): Promise<Page>;
  softDelete(id: string, at: string): Promise<void>;
  slugExists(spaceId: string, parentId: string | null, slug: string): Promise<boolean>;
  search(spaceId: string, query: string, limit: number): Promise<SearchHit[]>;
}

export interface VersionsRepo {
  create(version: NewVersion): Promise<PageVersion>;
  listByPage(pageId: string, limit: number): Promise<PageVersion[]>;
  findByVersion(pageId: string, version: number): Promise<PageVersion | null>;
}

export interface GrantsRepo {
  get(pageId: string, principalId: string): Promise<PageGrant | null>;
  upsert(grant: PageGrant): Promise<void>;
  listByPage(pageId: string): Promise<PageGrant[]>;
}

export interface SuggestionsRepo {
  create(input: NewSuggestion): Promise<PageSuggestion>;
  findById(id: string): Promise<PageSuggestion | null>;
  listByPage(pageId: string): Promise<PageSuggestion[]>;
  update(
    id: string,
    patch: {
      status: PageSuggestion['status'];
      decidedByPrincipalId: string;
      decidedAt: string;
    },
  ): Promise<PageSuggestion>;
}

export interface CollabStatesRepo {
  get(pageId: string): Promise<Uint8Array | null>;
  put(pageId: string, state: Uint8Array, at: string): Promise<void>;
  delete(pageId: string): Promise<void>;
}

export interface RepoUpdatePatch {
  responsibility?: string;
  ownerPrincipalId?: string | null;
  description?: string | null;
  localRun?: string | null;
  conventions?: string | null;
  forbidden?: string | null;
  defaultBranch?: string;
  archived?: boolean;
  updatedAt: string;
}

export interface ReposRepo {
  upsert(input: {
    id: string;
    spaceId: string;
    giteeFullName: string;
    name: string;
    description: string | null;
    responsibility: string;
    ownerPrincipalId: string | null;
    localRun: string | null;
    conventions: string | null;
    forbidden: string | null;
    defaultBranch: string;
    createdAt: string;
    updatedAt: string;
  }): Promise<RepoRegistration>;
  findById(id: string): Promise<RepoRegistration | null>;
  findByFullName(spaceId: string, giteeFullName: string): Promise<RepoRegistration | null>;
  /** 大小写不敏感、跨空间：同一个 Gitee 仓库可在多个空间登记 */
  listByFullName(giteeFullName: string): Promise<RepoRegistration[]>;
  listBySpace(spaceId: string): Promise<RepoRegistration[]>;
  update(id: string, patch: RepoUpdatePatch): Promise<RepoRegistration>;
  remove(id: string): Promise<void>;
}

export interface AuditRepo {
  append(entry: AuditLogEntry & { ip: string | null; userAgent: string | null }): Promise<void>;
  list(spaceId: string, options: { limit: number; before?: string }): Promise<AuditLogEntry[]>;
}

export interface GiteeTokensRepo {
  put(principalId: string, encryptedToken: string, scope: string | null, at: string): Promise<void>;
  get(principalId: string): Promise<{ encryptedToken: string; scope: string | null } | null>;
  remove(principalId: string): Promise<void>;
}

export interface WorkItemUpsertInput {
  id: string;
  spaceId: string;
  repoId: string;
  kind: WorkItemKind;
  externalNumber: string;
  title: string;
  bodyMd: string;
  state: string;
  authorLogin: string | null;
  htmlUrl: string | null;
  sourceUpdatedAt: string;
  now: string;
}

export interface WorkItemsRepo {
  /** 键为 (repoId, kind, externalNumber)；入站 sourceUpdatedAt 严格早于库内值时不覆盖，applied=false */
  upsertFromSource(input: WorkItemUpsertInput): Promise<{ item: WorkItem; applied: boolean }>;
  findById(id: string): Promise<WorkItem | null>;
  findByKey(repoId: string, kind: WorkItemKind, externalNumber: string): Promise<WorkItem | null>;
  list(
    spaceId: string,
    opts: {
      kind?: WorkItemKind;
      state?: string;
      repoId?: string;
      limit: number;
      before?: string;
    },
  ): Promise<WorkItem[]>;
  setLinkedPage(id: string, pageId: string | null, at: string): Promise<WorkItem>;
}

export interface WorkItemCommentsRepo {
  /** 同 (workItemId, externalId) 已存在时不覆盖，返回已有记录且 created=false */
  addIfAbsent(input: WorkItemComment): Promise<{ comment: WorkItemComment; created: boolean }>;
  /** 按 sourceCreatedAt 升序 */
  listByItem(workItemId: string, limit: number): Promise<WorkItemComment[]>;
}

export interface WebhookEventsRepo {
  /** true = 首次出现；false = 重复 */
  recordIfNew(input: {
    id: string;
    provider: 'gitee';
    eventKey: string;
    eventType: string;
    at: string;
  }): Promise<boolean>;
}

export interface RepoPorts {
  users: UsersRepo;
  principals: PrincipalsRepo;
  tokens: ApiTokensRepo;
  spaces: SpacesRepo;
  members: MembersRepo;
  pages: PagesRepo;
  versions: VersionsRepo;
  grants: GrantsRepo;
  suggestions: SuggestionsRepo;
  repos: ReposRepo;
  audit: AuditRepo;
  giteeTokens: GiteeTokensRepo;
  collab: CollabStatesRepo;
  workItems: WorkItemsRepo;
  workItemComments: WorkItemCommentsRepo;
  webhookEvents: WebhookEventsRepo;
}

export interface Db {
  readonly ports: RepoPorts;
  /** 写操作在事务中执行；memory 实现直接透传 */
  tx<T>(fn: (ports: RepoPorts) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

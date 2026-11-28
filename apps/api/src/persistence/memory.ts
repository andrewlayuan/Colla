import {
  htmlToText,
  type AuditLogEntry,
  type Page,
  type Principal,
  type SpaceRole,
  type User,
} from '@colla/shared';
import type {
  CollabStatesRepo,
  ApiTokensRepo,
  AuditRepo,
  Db,
  GiteeTokensRepo,
  GrantsRepo,
  MembersRepo,
  PagesRepo,
  PrincipalsRepo,
  RepoPorts,
  ReposRepo,
  SearchHit,
  SpacesRepo,
  SuggestionsRepo,
  UsersRepo,
  VersionsRepo,
} from './ports.js';

const clone = <T>(value: T): T => structuredClone(value);

/** 内存实现：单元测试与 `COLLA_PERSISTENCE=memory` 本地试用 */
export function createMemoryDb(): Db {
  const users = new Map<string, User>();
  const principals = new Map<string, Principal>();
  const tokens = new Map<
    string,
    {
      id: string;
      principalId: string;
      name: string;
      hash: string;
      createdBy: string | null;
      createdAt: string;
      revokedAt: string | null;
      lastUsedAt: string | null;
    }
  >();
  const spaces = new Map<string, import('@colla/shared').Space>();
  const members = new Map<string, import('@colla/shared').SpaceMember>();
  const pages = new Map<string, Page>();
  const versions = new Map<string, import('@colla/shared').PageVersion[]>();
  const grants = new Map<string, import('@colla/shared').PageGrant>();
  const suggestions = new Map<string, import('@colla/shared').PageSuggestion>();
  const repos = new Map<string, import('@colla/shared').RepoRegistration>();
  const audits: Array<AuditLogEntry & { ip: string | null; userAgent: string | null }> = [];
  const giteeTokens = new Map<string, { encryptedToken: string; scope: string | null }>();
  const collabStates = new Map<string, Uint8Array>();

  const memberKey = (spaceId: string, principalId: string) => `${spaceId}:${principalId}`;
  const grantKey = (pageId: string, principalId: string) => `${pageId}:${principalId}`;

  const usersRepo: UsersRepo = {
    async upsertFromGitee(input) {
      const existing = [...users.values()].find((u) => u.giteeId === input.giteeId);
      const now = new Date().toISOString();
      if (existing) {
        const updated: User = {
          ...existing,
          giteeLogin: input.giteeLogin,
          name: input.name,
          avatarUrl: input.avatarUrl,
          email: input.email,
        };
        users.set(updated.id, updated);
        return clone(updated);
      }
      const created: User = {
        id: crypto.randomUUID(),
        giteeId: input.giteeId,
        giteeLogin: input.giteeLogin,
        name: input.name,
        avatarUrl: input.avatarUrl,
        email: input.email,
        createdAt: now,
        lastLoginAt: null,
      };
      users.set(created.id, created);
      return clone(created);
    },
    async findById(id) {
      const user = users.get(id);
      return user ? clone(user) : null;
    },
    async setPlatformAdmin(id, flag) {
      const user = users.get(id);
      if (!user) return;
      users.set(id, { ...user, isPlatformAdmin: flag } as User & {
        isPlatformAdmin: boolean;
      });
      for (const p of principals.values()) {
        if (p.userId === id) principals.set(p.id, { ...p, isPlatformAdmin: flag });
      }
    },
    async touchLogin(id, at) {
      const user = users.get(id);
      if (user) users.set(id, { ...user, lastLoginAt: at });
    },
  };

  const principalsRepo: PrincipalsRepo = {
    async create(input) {
      const principal: Principal = {
        id: input.id,
        type: input.type,
        displayName: input.displayName,
        userId: input.userId,
        isPlatformAdmin: input.isPlatformAdmin ?? false,
      };
      principals.set(principal.id, principal);
      return clone(principal);
    },
    async findById(id) {
      const p = principals.get(id);
      return p ? clone(p) : null;
    },
    async findHumanByUserId(userId) {
      const p = [...principals.values()].find((x) => x.userId === userId && x.type === 'human');
      return p ? clone(p) : null;
    },
    async setRevoked() {
      /* 内存实现：撤销通过 token 层完成 */
    },
  };

  const tokensRepo: ApiTokensRepo = {
    async create(input) {
      tokens.set(input.id, {
        id: input.id,
        principalId: input.principalId,
        name: input.name,
        hash: input.tokenHash,
        createdBy: input.createdByPrincipalId,
        createdAt: input.createdAt,
        revokedAt: null,
        lastUsedAt: null,
      });
    },
    async findByHash(hash) {
      const found = [...tokens.values()].find((t) => t.hash === hash);
      return found
        ? {
            tokenId: found.id,
            principalId: found.principalId,
            revokedAt: found.revokedAt,
          }
        : null;
    },
    async listForPrincipal(principalId) {
      return [...tokens.values()]
        .filter((t) => t.principalId === principalId)
        .map((t) => ({
          id: t.id,
          name: t.name,
          createdAt: t.createdAt,
          revokedAt: t.revokedAt,
          lastUsedAt: t.lastUsedAt,
        }));
    },
    async revokeByPrincipal(principalId, at) {
      for (const [id, token] of tokens) {
        if (token.principalId === principalId && !token.revokedAt)
          tokens.set(id, { ...token, revokedAt: at });
      }
    },
    async touchLastUsed(id, at) {
      const token = tokens.get(id);
      if (token) tokens.set(id, { ...token, lastUsedAt: at });
    },
  };

  const spacesRepo: SpacesRepo = {
    async create(space) {
      const created: import('@colla/shared').Space = {
        ...space,
        deletedAt: null,
      };
      spaces.set(created.id, created);
      return clone(created);
    },
    async findById(id) {
      const s = spaces.get(id);
      return s && !s.deletedAt ? clone(s) : null;
    },
    async findByKey(key) {
      const s = [...spaces.values()].find((x) => x.key === key && !x.deletedAt);
      return s ? clone(s) : null;
    },
    async listForPrincipal(principalId) {
      return [...spaces.values()]
        .filter((s) => !s.deletedAt)
        .map((s) => {
          const membership = members.get(memberKey(s.id, principalId));
          if (!membership) return null;
          const memberCount = [...members.values()].filter((m) => m.spaceId === s.id).length;
          return {
            ...clone(s),
            role: membership.role as SpaceRole,
            memberCount,
          };
        })
        .filter(
          (
            x,
          ): x is import('@colla/shared').Space & {
            role: SpaceRole;
            memberCount: number;
          } => x !== null,
        )
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async listAll() {
      return [...spaces.values()]
        .filter((s) => !s.deletedAt)
        .map((s) => ({
          ...clone(s),
          memberCount: [...members.values()].filter((m) => m.spaceId === s.id).length,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async update(id, patch) {
      const space = spaces.get(id);
      if (!space) throw new Error('space not found');
      const next = { ...space, ...patch } as import('@colla/shared').Space;
      spaces.set(id, next);
      return clone(next);
    },
    async softDelete(id, at) {
      const space = spaces.get(id);
      if (space) spaces.set(id, { ...space, deletedAt: at });
    },
  };

  const membersRepo: MembersRepo = {
    async upsert(member) {
      members.set(memberKey(member.spaceId, member.principalId), clone(member));
    },
    async get(spaceId, principalId) {
      const m = members.get(memberKey(spaceId, principalId));
      return m ? clone(m) : null;
    },
    async remove(spaceId, principalId) {
      members.delete(memberKey(spaceId, principalId));
    },
    async list(spaceId) {
      return [...members.values()]
        .filter((m) => m.spaceId === spaceId)
        .map((m) => {
          const p = principals.get(m.principalId);
          return {
            ...clone(m),
            displayName: p?.displayName ?? '未知',
            type: p?.type ?? 'human',
          };
        });
    },
    async countOwners(spaceId) {
      return [...members.values()].filter((m) => m.spaceId === spaceId && m.role === 'owner')
        .length;
    },
  };

  const pagesRepo: PagesRepo = {
    async create(page) {
      const created: Page = {
        ...page,
        updatedByPrincipalId: page.createdByPrincipalId,
        deletedAt: null,
      };
      pages.set(created.id, created);
      return clone(created);
    },
    async findById(id) {
      const p = pages.get(id);
      return p && !p.deletedAt ? clone(p) : null;
    },
    async listBySpace(spaceId) {
      return [...pages.values()]
        .filter((p) => p.spaceId === spaceId && !p.deletedAt)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title))
        .map(clone);
    },
    async update(id, patch) {
      const page = pages.get(id);
      if (!page) throw new Error('page not found');
      const next = { ...page, ...patch } as Page;
      pages.set(id, next);
      return clone(next);
    },
    async softDelete(id, at) {
      const page = pages.get(id);
      if (page) pages.set(id, { ...page, deletedAt: at });
    },
    async slugExists(spaceId, parentId, slug) {
      return [...pages.values()].some(
        (p) => p.spaceId === spaceId && p.parentId === parentId && p.slug === slug && !p.deletedAt,
      );
    },
    async search(spaceId, query, limit): Promise<SearchHit[]> {
      const needle = query.toLowerCase();
      return [...pages.values()]
        .filter((p) => p.spaceId === spaceId && !p.deletedAt)
        .filter(
          (p) =>
            p.title.toLowerCase().includes(needle) ||
            htmlToText(p.contentHtml).toLowerCase().includes(needle),
        )
        .slice(0, limit)
        .map((p) => {
          const text = htmlToText(p.contentHtml);
          const idx = text.toLowerCase().indexOf(needle);
          const from = idx > 40 ? idx - 40 : 0;
          return {
            pageId: p.id,
            title: p.title,
            snippet: (from > 0 ? '…' : '') + text.slice(from, from + 160),
            version: p.version,
            updatedAt: p.updatedAt,
          };
        });
    },
  };

  const versionsRepo: VersionsRepo = {
    async create(version) {
      const list = versions.get(version.pageId) ?? [];
      list.push(clone(version));
      versions.set(version.pageId, list);
      return clone(version);
    },
    async listByPage(pageId, limit) {
      const list = [...(versions.get(pageId) ?? [])].sort((a, b) => b.version - a.version);
      return clone(list.slice(0, limit));
    },
    async findByVersion(pageId, version) {
      const found = (versions.get(pageId) ?? []).find((v) => v.version === version);
      return found ? clone(found) : null;
    },
  };

  const grantsRepo: GrantsRepo = {
    async get(pageId, principalId) {
      const g = grants.get(grantKey(pageId, principalId));
      return g ? clone(g) : null;
    },
    async upsert(grant) {
      grants.set(grantKey(grant.pageId, grant.principalId), clone(grant));
    },
    async listByPage(pageId) {
      return [...grants.values()].filter((g) => g.pageId === pageId).map(clone);
    },
  };

  const suggestionsRepo: SuggestionsRepo = {
    async create(input) {
      const created = {
        ...input,
        status: 'pending' as const,
        decidedByPrincipalId: null,
        decidedAt: null,
      };
      suggestions.set(created.id, created);
      return clone(created);
    },
    async findById(id) {
      const s = suggestions.get(id);
      return s ? clone(s) : null;
    },
    async listByPage(pageId) {
      return [...suggestions.values()]
        .filter((s) => s.pageId === pageId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(clone);
    },
    async update(id, patch) {
      const s = suggestions.get(id);
      if (!s) throw new Error('suggestion not found');
      const next = { ...s, ...patch };
      suggestions.set(id, next);
      return clone(next);
    },
  };

  const reposRepo: ReposRepo = {
    async upsert(input) {
      const existing = [...repos.values()].find(
        (r) =>
          r.spaceId === input.spaceId &&
          r.giteeFullName.toLowerCase() === input.giteeFullName.toLowerCase(),
      );
      // 与 Postgres 实现保持一致：可空字段只在新值非空时覆盖
      const record: import('@colla/shared').RepoRegistration = {
        id: existing?.id ?? input.id,
        spaceId: input.spaceId,
        giteeFullName: existing?.giteeFullName ?? input.giteeFullName,
        name: input.name,
        description: input.description ?? existing?.description ?? null,
        responsibility: input.responsibility,
        ownerPrincipalId: input.ownerPrincipalId ?? existing?.ownerPrincipalId ?? null,
        localRun: input.localRun ?? existing?.localRun ?? null,
        conventions: input.conventions ?? existing?.conventions ?? null,
        forbidden: input.forbidden ?? existing?.forbidden ?? null,
        defaultBranch: input.defaultBranch,
        archived: existing?.archived ?? false,
        createdAt: existing?.createdAt ?? input.createdAt,
        updatedAt: input.updatedAt,
      };
      repos.set(record.id, record);
      return clone(record);
    },
    async findById(id) {
      const r = repos.get(id);
      return r ? clone(r) : null;
    },
    async findByFullName(spaceId, giteeFullName) {
      const r = [...repos.values()].find(
        (x) =>
          x.spaceId === spaceId && x.giteeFullName.toLowerCase() === giteeFullName.toLowerCase(),
      );
      return r ? clone(r) : null;
    },
    async listBySpace(spaceId) {
      return [...repos.values()].filter((r) => r.spaceId === spaceId).map(clone);
    },
    async update(id, patch) {
      const repo = repos.get(id);
      if (!repo) throw new Error('repo not found');
      const next = {
        ...repo,
        ...patch,
      } as import('@colla/shared').RepoRegistration;
      repos.set(id, next);
      return clone(next);
    },
    async remove(id) {
      repos.delete(id);
    },
  };

  const auditRepo: AuditRepo = {
    async append(entry) {
      audits.push(clone(entry));
    },
    async list(spaceId, options) {
      return audits
        .filter((a) => a.spaceId === spaceId)
        .filter((a) => (options.before ? a.createdAt < options.before : true))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, options.limit)
        .map(clone);
    },
  };

  const giteeTokensRepo: GiteeTokensRepo = {
    async put(principalId, encryptedToken, scope) {
      giteeTokens.set(principalId, { encryptedToken, scope });
    },
    async get(principalId) {
      return giteeTokens.get(principalId) ?? null;
    },
    async remove(principalId) {
      giteeTokens.delete(principalId);
    },
  };

  const collabRepo: CollabStatesRepo = {
    async get(pageId) {
      const state = collabStates.get(pageId);
      return state ? new Uint8Array(state) : null;
    },
    async put(pageId, state) {
      collabStates.set(pageId, new Uint8Array(state));
    },
    async delete(pageId) {
      collabStates.delete(pageId);
    },
  };

  const ports: RepoPorts = {
    users: usersRepo,
    principals: principalsRepo,
    tokens: tokensRepo,
    spaces: spacesRepo,
    members: membersRepo,
    pages: pagesRepo,
    versions: versionsRepo,
    grants: grantsRepo,
    suggestions: suggestionsRepo,
    repos: reposRepo,
    audit: auditRepo,
    giteeTokens: giteeTokensRepo,
    collab: collabRepo,
  };

  return {
    ports,
    async tx(fn) {
      return fn(ports);
    },
    async close() {
      /* no-op */
    },
  };
}

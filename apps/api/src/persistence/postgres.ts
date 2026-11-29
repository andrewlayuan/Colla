import { Pool, type PoolClient, type QueryResultRow } from 'pg';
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
} from '@colla/shared';
import type {
  ApiTokensRepo,
  AuditRepo,
  CollabStatesRepo,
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
  WebhookEventsRepo,
  WorkItemCommentsRepo,
  WorkItemsRepo,
} from './ports.js';

interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : String(value);
const isoOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : iso(value);

function toUser(row: Record<string, unknown>): User {
  return {
    id: row.id as string,
    giteeId: row.gitee_id as string,
    giteeLogin: row.gitee_login as string,
    name: (row.name as string | null) ?? null,
    avatarUrl: (row.avatar_url as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    createdAt: iso(row.created_at),
    lastLoginAt: isoOrNull(row.last_login_at),
  };
}

function toPrincipal(row: Record<string, unknown>): Principal {
  return {
    id: row.id as string,
    type: row.type as Principal['type'],
    displayName: row.display_name as string,
    userId: (row.user_id as string | null) ?? null,
    isPlatformAdmin: Boolean(row.is_platform_admin),
  };
}

function toSpace(row: Record<string, unknown>): Space {
  return {
    id: row.id as string,
    key: row.key as string,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    template: row.template as Space['template'],
    ownerPrincipalId: row.owner_principal_id as string,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    deletedAt: isoOrNull(row.deleted_at),
  };
}

function toPage(row: Record<string, unknown>): Page {
  return {
    id: row.id as string,
    spaceId: row.space_id as string,
    parentId: (row.parent_id as string | null) ?? null,
    title: row.title as string,
    slug: row.slug as string,
    contentHtml: row.content_html as string,
    visibility: row.visibility as Page['visibility'],
    sortOrder: Number(row.sort_order),
    version: Number(row.version),
    createdByPrincipalId: row.created_by_principal_id as string,
    updatedByPrincipalId: (row.updated_by_principal_id as string | null) ?? null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    deletedAt: isoOrNull(row.deleted_at),
  };
}

function toVersion(row: Record<string, unknown>): PageVersion {
  return {
    id: row.id as string,
    pageId: row.page_id as string,
    version: Number(row.version),
    title: row.title as string,
    contentHtml: row.content_html as string,
    authorPrincipalId: row.author_principal_id as string,
    authorType: row.author_type as PageVersion['authorType'],
    changeNote: (row.change_note as string | null) ?? null,
    createdAt: iso(row.created_at),
  };
}

function toSuggestion(row: Record<string, unknown>): PageSuggestion {
  return {
    id: row.id as string,
    pageId: row.page_id as string,
    baseVersion: Number(row.base_version),
    title: row.title as string,
    contentHtml: row.content_html as string,
    authorPrincipalId: row.author_principal_id as string,
    authorType: row.author_type as PageSuggestion['authorType'],
    status: row.status as PageSuggestion['status'],
    decidedByPrincipalId: (row.decided_by_principal_id as string | null) ?? null,
    decidedAt: isoOrNull(row.decided_at),
    createdAt: iso(row.created_at),
  };
}

function toRepo(row: Record<string, unknown>): RepoRegistration {
  return {
    id: row.id as string,
    spaceId: row.space_id as string,
    giteeFullName: row.gitee_full_name as string,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    responsibility: row.responsibility as string,
    ownerPrincipalId: (row.owner_principal_id as string | null) ?? null,
    localRun: (row.local_run as string | null) ?? null,
    conventions: (row.conventions as string | null) ?? null,
    forbidden: (row.forbidden as string | null) ?? null,
    defaultBranch: row.default_branch as string,
    archived: Boolean(row.archived),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toWorkItem(row: Record<string, unknown>): WorkItem {
  return {
    id: row.id as string,
    spaceId: row.space_id as string,
    repoId: row.repo_id as string,
    kind: row.kind as WorkItem['kind'],
    externalNumber: row.external_number as string,
    title: row.title as string,
    bodyMd: row.body_md as string,
    state: row.state as string,
    authorLogin: (row.author_login as string | null) ?? null,
    htmlUrl: (row.html_url as string | null) ?? null,
    linkedPageId: (row.linked_page_id as string | null) ?? null,
    sourceUpdatedAt: iso(row.source_updated_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function toWorkItemComment(row: Record<string, unknown>): WorkItemComment {
  return {
    id: row.id as string,
    workItemId: row.work_item_id as string,
    externalId: row.external_id as string,
    authorLogin: (row.author_login as string | null) ?? null,
    bodyMd: row.body_md as string,
    htmlUrl: (row.html_url as string | null) ?? null,
    sourceCreatedAt: iso(row.source_created_at),
  };
}

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (m) => `\\${m}`);

function createPorts(q: Queryable): RepoPorts {
  const users: UsersRepo = {
    async upsertFromGitee(input) {
      const { rows } = await q.query(
        `INSERT INTO users (id, gitee_id, gitee_login, name, avatar_url, email, created_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, now())
         ON CONFLICT (gitee_id) DO UPDATE
           SET gitee_login = EXCLUDED.gitee_login,
               name = EXCLUDED.name,
               avatar_url = EXCLUDED.avatar_url,
               email = EXCLUDED.email
         RETURNING *`,
        [input.giteeId, input.giteeLogin, input.name, input.avatarUrl, input.email],
      );
      return toUser(rows[0] as Record<string, unknown>);
    },
    async findById(id) {
      const { rows } = await q.query('SELECT * FROM users WHERE id = $1', [id]);
      return rows[0] ? toUser(rows[0] as Record<string, unknown>) : null;
    },
    async setPlatformAdmin(id, flag) {
      await q.query('UPDATE users SET is_platform_admin = $2 WHERE id = $1', [id, flag]);
      await q.query('UPDATE principals SET is_platform_admin = $2 WHERE user_id = $1', [id, flag]);
    },
    async touchLogin(id, at) {
      await q.query('UPDATE users SET last_login_at = $2 WHERE id = $1', [id, at]);
    },
  };

  const principals: PrincipalsRepo = {
    async create(input) {
      const { rows } = await q.query(
        `INSERT INTO principals (id, type, display_name, user_id, is_platform_admin, created_at)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [
          input.id,
          input.type,
          input.displayName,
          input.userId,
          input.isPlatformAdmin ?? false,
          input.createdAt,
        ],
      );
      return toPrincipal(rows[0] as Record<string, unknown>);
    },
    async findById(id) {
      const { rows } = await q.query(
        `SELECT p.*, COALESCE(u.is_platform_admin, false) AS is_platform_admin
           FROM principals p LEFT JOIN users u ON u.id = p.user_id
          WHERE p.id = $1 AND p.revoked_at IS NULL`,
        [id],
      );
      return rows[0] ? toPrincipal(rows[0] as Record<string, unknown>) : null;
    },
    async findHumanByUserId(userId) {
      const { rows } = await q.query(
        `SELECT p.*, COALESCE(u.is_platform_admin, false) AS is_platform_admin
           FROM principals p LEFT JOIN users u ON u.id = p.user_id
          WHERE p.user_id = $1 AND p.type = 'human' AND p.revoked_at IS NULL`,
        [userId],
      );
      return rows[0] ? toPrincipal(rows[0] as Record<string, unknown>) : null;
    },
    async setRevoked(id, at) {
      await q.query('UPDATE principals SET revoked_at = $2 WHERE id = $1', [id, at]);
    },
  };

  const tokens: ApiTokensRepo = {
    async create(input) {
      await q.query(
        `INSERT INTO api_tokens (id, principal_id, name, token_hash, created_by_principal_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          input.id,
          input.principalId,
          input.name,
          input.tokenHash,
          input.createdByPrincipalId,
          input.createdAt,
        ],
      );
    },
    async findByHash(tokenHash) {
      const { rows } = await q.query(
        'SELECT id, principal_id, revoked_at FROM api_tokens WHERE token_hash = $1',
        [tokenHash],
      );
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        tokenId: row.id as string,
        principalId: row.principal_id as string,
        revokedAt: isoOrNull(row.revoked_at),
      };
    },
    async listForPrincipal(principalId) {
      const { rows } = await q.query(
        `SELECT id, name, created_at, revoked_at, last_used_at FROM api_tokens
          WHERE principal_id = $1 ORDER BY created_at DESC`,
        [principalId],
      );
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: row.id as string,
          name: row.name as string,
          createdAt: iso(row.created_at),
          revokedAt: isoOrNull(row.revoked_at),
          lastUsedAt: isoOrNull(row.last_used_at),
        };
      });
    },
    async revokeByPrincipal(principalId, at) {
      await q.query(
        'UPDATE api_tokens SET revoked_at = $2 WHERE principal_id = $1 AND revoked_at IS NULL',
        [principalId, at],
      );
    },
    async touchLastUsed(id, at) {
      await q.query('UPDATE api_tokens SET last_used_at = $2 WHERE id = $1', [id, at]);
    },
  };

  const spaces: SpacesRepo = {
    async create(space) {
      const { rows } = await q.query(
        `INSERT INTO spaces (id, key, name, description, template, owner_principal_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          space.id,
          space.key,
          space.name,
          space.description,
          space.template,
          space.ownerPrincipalId,
          space.createdAt,
          space.updatedAt,
        ],
      );
      return toSpace(rows[0] as Record<string, unknown>);
    },
    async findById(id) {
      const { rows } = await q.query('SELECT * FROM spaces WHERE id = $1 AND deleted_at IS NULL', [
        id,
      ]);
      return rows[0] ? toSpace(rows[0] as Record<string, unknown>) : null;
    },
    async findByKey(key) {
      const { rows } = await q.query('SELECT * FROM spaces WHERE key = $1 AND deleted_at IS NULL', [
        key,
      ]);
      return rows[0] ? toSpace(rows[0] as Record<string, unknown>) : null;
    },
    async listForPrincipal(principalId) {
      const { rows } = await q.query(
        `SELECT s.*, m.role, (SELECT count(*) FROM space_members x WHERE x.space_id = s.id) AS member_count
           FROM spaces s
           JOIN space_members m ON m.space_id = s.id AND m.principal_id = $1
          WHERE s.deleted_at IS NULL
          ORDER BY s.name`,
        [principalId],
      );
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          ...toSpace(row),
          role: row.role as SpaceRole,
          memberCount: Number(row.member_count),
        };
      });
    },
    async listAll() {
      const { rows } = await q.query(
        `SELECT s.*, (SELECT count(*) FROM space_members x WHERE x.space_id = s.id) AS member_count
           FROM spaces s
          WHERE s.deleted_at IS NULL
          ORDER BY s.name`,
      );
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        return { ...toSpace(row), memberCount: Number(row.member_count) };
      });
    },
    async update(id, patch) {
      const { rows } = await q.query(
        `UPDATE spaces SET
           name = COALESCE($2, name),
           description = CASE WHEN $3::boolean THEN $4 ELSE description END,
           updated_at = $5
         WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
        [
          id,
          patch.name ?? null,
          patch.description !== undefined,
          patch.description ?? null,
          patch.updatedAt,
        ],
      );
      return toSpace(rows[0] as Record<string, unknown>);
    },
    async softDelete(id, at) {
      await q.query('UPDATE spaces SET deleted_at = $2 WHERE id = $1', [id, at]);
    },
  };

  const members: MembersRepo = {
    async upsert(member) {
      await q.query(
        `INSERT INTO space_members (space_id, principal_id, role, created_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (space_id, principal_id) DO UPDATE SET role = EXCLUDED.role`,
        [member.spaceId, member.principalId, member.role, member.createdAt],
      );
    },
    async get(spaceId, principalId) {
      const { rows } = await q.query(
        'SELECT * FROM space_members WHERE space_id = $1 AND principal_id = $2',
        [spaceId, principalId],
      );
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        spaceId: row.space_id as string,
        principalId: row.principal_id as string,
        role: row.role as SpaceRole,
        createdAt: iso(row.created_at),
      };
    },
    async remove(spaceId, principalId) {
      await q.query('DELETE FROM space_members WHERE space_id = $1 AND principal_id = $2', [
        spaceId,
        principalId,
      ]);
    },
    async list(spaceId) {
      const { rows } = await q.query(
        `SELECT m.*, p.display_name, p.type FROM space_members m
           JOIN principals p ON p.id = m.principal_id
          WHERE m.space_id = $1 ORDER BY m.created_at`,
        [spaceId],
      );
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          spaceId: row.space_id as string,
          principalId: row.principal_id as string,
          role: row.role as SpaceRole,
          createdAt: iso(row.created_at),
          displayName: row.display_name as string,
          type: row.type as Principal['type'],
        };
      });
    },
    async countOwners(spaceId) {
      const { rows } = await q.query(
        "SELECT count(*)::int AS c FROM space_members WHERE space_id = $1 AND role = 'owner'",
        [spaceId],
      );
      return Number((rows[0] as Record<string, unknown>).c);
    },
  };

  const pages: PagesRepo = {
    async create(page) {
      const { rows } = await q.query(
        `INSERT INTO pages (id, space_id, parent_id, title, slug, content_html, visibility, sort_order, version,
                            created_by_principal_id, updated_by_principal_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$11) RETURNING *`,
        [
          page.id,
          page.spaceId,
          page.parentId,
          page.title,
          page.slug,
          page.contentHtml,
          page.visibility,
          page.sortOrder,
          page.version,
          page.createdByPrincipalId,
          page.createdAt,
        ],
      );
      return toPage(rows[0] as Record<string, unknown>);
    },
    async findById(id) {
      const { rows } = await q.query('SELECT * FROM pages WHERE id = $1 AND deleted_at IS NULL', [
        id,
      ]);
      return rows[0] ? toPage(rows[0] as Record<string, unknown>) : null;
    },
    async listBySpace(spaceId) {
      const { rows } = await q.query(
        'SELECT * FROM pages WHERE space_id = $1 AND deleted_at IS NULL ORDER BY sort_order, title',
        [spaceId],
      );
      return rows.map((r) => toPage(r as Record<string, unknown>));
    },
    async update(id, patch) {
      const { rows } = await q.query(
        `UPDATE pages SET
           title = COALESCE($2, title),
           content_html = COALESCE($3, content_html),
           parent_id = CASE WHEN $4::boolean THEN $5::uuid ELSE parent_id END,
           visibility = COALESCE($6, visibility),
           sort_order = COALESCE($7, sort_order),
           version = COALESCE($8, version),
           updated_by_principal_id = COALESCE($9, updated_by_principal_id),
           updated_at = COALESCE($10, updated_at)
         WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
        [
          id,
          patch.title ?? null,
          patch.contentHtml ?? null,
          patch.parentId !== undefined,
          patch.parentId ?? null,
          patch.visibility ?? null,
          patch.sortOrder ?? null,
          patch.version ?? null,
          patch.updatedByPrincipalId ?? null,
          patch.updatedAt ?? null,
        ],
      );
      return toPage(rows[0] as Record<string, unknown>);
    },
    async softDelete(id, at) {
      await q.query('UPDATE pages SET deleted_at = $2 WHERE id = $1', [id, at]);
    },
    async slugExists(spaceId, parentId, slug) {
      const { rows } = await q.query(
        `SELECT 1 FROM pages
          WHERE space_id = $1 AND COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid) =
                COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
            AND slug = $3 AND deleted_at IS NULL LIMIT 1`,
        [spaceId, parentId, slug],
      );
      return rows.length > 0;
    },
    async search(spaceId, query, limit): Promise<SearchHit[]> {
      const pattern = `%${escapeLike(query)}%`;
      const { rows } = await q.query(
        `SELECT id, title, version, updated_at,
                CASE WHEN title ILIKE $2 THEN title
                     ELSE regexp_replace(content_html, '<[^>]*>', ' ', 'g') END AS snippet
           FROM pages
          WHERE space_id = $1 AND deleted_at IS NULL
            AND (title ILIKE $2 OR content_html ILIKE $2)
          ORDER BY updated_at DESC LIMIT $3`,
        [spaceId, pattern, limit],
      );
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        const snippet = String(row.snippet ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 200);
        return {
          pageId: row.id as string,
          title: row.title as string,
          snippet,
          version: Number(row.version),
          updatedAt: iso(row.updated_at),
        };
      });
    },
  };

  const versions: VersionsRepo = {
    async create(version) {
      const { rows } = await q.query(
        `INSERT INTO page_versions (id, page_id, version, title, content_html, author_principal_id, author_type, change_note, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          version.id,
          version.pageId,
          version.version,
          version.title,
          version.contentHtml,
          version.authorPrincipalId,
          version.authorType,
          version.changeNote,
          version.createdAt,
        ],
      );
      return toVersion(rows[0] as Record<string, unknown>);
    },
    async listByPage(pageId, limit) {
      const { rows } = await q.query(
        'SELECT * FROM page_versions WHERE page_id = $1 ORDER BY version DESC LIMIT $2',
        [pageId, limit],
      );
      return rows.map((r) => toVersion(r as Record<string, unknown>));
    },
    async findByVersion(pageId, version) {
      const { rows } = await q.query(
        'SELECT * FROM page_versions WHERE page_id = $1 AND version = $2',
        [pageId, version],
      );
      return rows[0] ? toVersion(rows[0] as Record<string, unknown>) : null;
    },
  };

  const grants: GrantsRepo = {
    async get(pageId, principalId) {
      const { rows } = await q.query(
        'SELECT * FROM page_grants WHERE page_id = $1 AND principal_id = $2',
        [pageId, principalId],
      );
      const row = rows[0] as Record<string, unknown> | undefined;
      if (!row) return null;
      return {
        pageId: row.page_id as string,
        principalId: row.principal_id as string,
        role: row.role as PageGrant['role'],
      };
    },
    async upsert(grant) {
      await q.query(
        `INSERT INTO page_grants (page_id, principal_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (page_id, principal_id) DO UPDATE SET role = EXCLUDED.role`,
        [grant.pageId, grant.principalId, grant.role],
      );
    },
    async listByPage(pageId) {
      const { rows } = await q.query('SELECT * FROM page_grants WHERE page_id = $1', [pageId]);
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          pageId: row.page_id as string,
          principalId: row.principal_id as string,
          role: row.role as PageGrant['role'],
        };
      });
    },
  };

  const suggestions: SuggestionsRepo = {
    async create(input) {
      const { rows } = await q.query(
        `INSERT INTO page_suggestions (id, page_id, base_version, title, content_html, note, author_principal_id, author_type, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [
          input.id,
          input.pageId,
          input.baseVersion,
          input.title,
          input.contentHtml,
          input.note,
          input.authorPrincipalId,
          input.authorType,
          input.createdAt,
        ],
      );
      return toSuggestion(rows[0] as Record<string, unknown>);
    },
    async findById(id) {
      const { rows } = await q.query('SELECT * FROM page_suggestions WHERE id = $1', [id]);
      return rows[0] ? toSuggestion(rows[0] as Record<string, unknown>) : null;
    },
    async listByPage(pageId) {
      const { rows } = await q.query(
        'SELECT * FROM page_suggestions WHERE page_id = $1 ORDER BY created_at DESC',
        [pageId],
      );
      return rows.map((r) => toSuggestion(r as Record<string, unknown>));
    },
    async update(id, patch) {
      const { rows } = await q.query(
        `UPDATE page_suggestions SET status = $2, decided_by_principal_id = $3, decided_at = $4
          WHERE id = $1 RETURNING *`,
        [id, patch.status, patch.decidedByPrincipalId, patch.decidedAt],
      );
      return toSuggestion(rows[0] as Record<string, unknown>);
    },
  };

  const repos: ReposRepo = {
    async upsert(input) {
      const { rows } = await q.query(
        `INSERT INTO repos (id, space_id, gitee_full_name, name, description, responsibility, owner_principal_id,
                            local_run, conventions, forbidden, default_branch, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (space_id, (lower(gitee_full_name))) DO UPDATE SET
           name = EXCLUDED.name,
           description = COALESCE(EXCLUDED.description, repos.description),
           responsibility = EXCLUDED.responsibility,
           owner_principal_id = COALESCE(EXCLUDED.owner_principal_id, repos.owner_principal_id),
           local_run = COALESCE(EXCLUDED.local_run, repos.local_run),
           conventions = COALESCE(EXCLUDED.conventions, repos.conventions),
           forbidden = COALESCE(EXCLUDED.forbidden, repos.forbidden),
           default_branch = EXCLUDED.default_branch,
           updated_at = EXCLUDED.updated_at
         RETURNING *`,
        [
          input.id,
          input.spaceId,
          input.giteeFullName,
          input.name,
          input.description,
          input.responsibility,
          input.ownerPrincipalId,
          input.localRun,
          input.conventions,
          input.forbidden,
          input.defaultBranch,
          input.createdAt,
          input.updatedAt,
        ],
      );
      return toRepo(rows[0] as Record<string, unknown>);
    },
    async findById(id) {
      const { rows } = await q.query('SELECT * FROM repos WHERE id = $1', [id]);
      return rows[0] ? toRepo(rows[0] as Record<string, unknown>) : null;
    },
    async findByFullName(spaceId, giteeFullName) {
      const { rows } = await q.query(
        'SELECT * FROM repos WHERE space_id = $1 AND lower(gitee_full_name) = lower($2)',
        [spaceId, giteeFullName],
      );
      return rows[0] ? toRepo(rows[0] as Record<string, unknown>) : null;
    },
    async listByFullName(giteeFullName) {
      const { rows } = await q.query(
        'SELECT * FROM repos WHERE lower(gitee_full_name) = lower($1) ORDER BY created_at',
        [giteeFullName],
      );
      return rows.map((r) => toRepo(r as Record<string, unknown>));
    },
    async listBySpace(spaceId) {
      const { rows } = await q.query(
        'SELECT * FROM repos WHERE space_id = $1 ORDER BY gitee_full_name',
        [spaceId],
      );
      return rows.map((r) => toRepo(r as Record<string, unknown>));
    },
    async update(id, patch) {
      const { rows } = await q.query(
        `UPDATE repos SET
           responsibility = COALESCE($2, responsibility),
           owner_principal_id = CASE WHEN $3::boolean THEN $4::uuid ELSE owner_principal_id END,
           description = CASE WHEN $5::boolean THEN $6 ELSE description END,
           local_run = CASE WHEN $7::boolean THEN $8 ELSE local_run END,
           conventions = CASE WHEN $9::boolean THEN $10 ELSE conventions END,
           forbidden = CASE WHEN $11::boolean THEN $12 ELSE forbidden END,
           default_branch = COALESCE($13, default_branch),
           archived = COALESCE($14, archived),
           updated_at = $15
         WHERE id = $1 RETURNING *`,
        [
          id,
          patch.responsibility ?? null,
          patch.ownerPrincipalId !== undefined,
          patch.ownerPrincipalId ?? null,
          patch.description !== undefined,
          patch.description ?? null,
          patch.localRun !== undefined,
          patch.localRun ?? null,
          patch.conventions !== undefined,
          patch.conventions ?? null,
          patch.forbidden !== undefined,
          patch.forbidden ?? null,
          patch.defaultBranch ?? null,
          patch.archived ?? null,
          patch.updatedAt,
        ],
      );
      return toRepo(rows[0] as Record<string, unknown>);
    },
    async remove(id) {
      await q.query('DELETE FROM repos WHERE id = $1', [id]);
    },
  };

  const audit: AuditRepo = {
    async append(entry) {
      await q.query(
        `INSERT INTO audit_logs (id, space_id, actor_principal_id, actor_type, action, target_type, target_id, metadata, ip, user_agent, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          entry.id,
          entry.spaceId,
          entry.actorPrincipalId,
          entry.actorType,
          entry.action,
          entry.targetType,
          entry.targetId,
          JSON.stringify(entry.metadata),
          entry.ip,
          entry.userAgent,
          entry.createdAt,
        ],
      );
    },
    async list(spaceId, options) {
      const { rows } = await q.query(
        `SELECT * FROM audit_logs WHERE space_id = $1 AND ($2::timestamptz IS NULL OR created_at < $2::timestamptz)
          ORDER BY created_at DESC LIMIT $3`,
        [spaceId, options.before ?? null, options.limit],
      );
      return rows.map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: row.id as string,
          spaceId: (row.space_id as string | null) ?? null,
          actorPrincipalId: row.actor_principal_id as string,
          actorType: row.actor_type as AuditLogEntry['actorType'],
          action: row.action as AuditLogEntry['action'],
          targetType: row.target_type as string,
          targetId: (row.target_id as string | null) ?? null,
          metadata: (row.metadata as Record<string, unknown>) ?? {},
          createdAt: iso(row.created_at),
        };
      });
    },
  };

  const giteeTokens: GiteeTokensRepo = {
    async put(principalId, encryptedToken, scope, at) {
      await q.query(
        `INSERT INTO gitee_tokens (principal_id, encrypted_token, scope, updated_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (principal_id) DO UPDATE SET encrypted_token = EXCLUDED.encrypted_token, scope = EXCLUDED.scope, updated_at = EXCLUDED.updated_at`,
        [principalId, encryptedToken, scope, at],
      );
    },
    async get(principalId) {
      const { rows } = await q.query(
        'SELECT encrypted_token, scope FROM gitee_tokens WHERE principal_id = $1',
        [principalId],
      );
      const row = rows[0] as Record<string, unknown> | undefined;
      return row
        ? {
            encryptedToken: row.encrypted_token as string,
            scope: (row.scope as string | null) ?? null,
          }
        : null;
    },
    async remove(principalId) {
      await q.query('DELETE FROM gitee_tokens WHERE principal_id = $1', [principalId]);
    },
  };

  const collab: CollabStatesRepo = {
    async get(pageId) {
      const { rows } = await q.query('SELECT state FROM page_collab_states WHERE page_id = $1', [
        pageId,
      ]);
      const row = rows[0] as { state: Buffer } | undefined;
      return row ? new Uint8Array(row.state) : null;
    },
    async put(pageId, state, at) {
      await q.query(
        `INSERT INTO page_collab_states (page_id, state, updated_at) VALUES ($1, $2, $3)
         ON CONFLICT (page_id) DO UPDATE SET state = EXCLUDED.state, updated_at = EXCLUDED.updated_at`,
        [pageId, Buffer.from(state), at],
      );
    },
    async delete(pageId) {
      await q.query('DELETE FROM page_collab_states WHERE page_id = $1', [pageId]);
    },
  };

  const workItems: WorkItemsRepo = {
    async upsertFromSource(input) {
      const { rows } = await q.query(
        `INSERT INTO work_items (id, space_id, repo_id, kind, external_number, title, body_md, state,
                                 author_login, html_url, source_updated_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)
         ON CONFLICT (repo_id, kind, external_number) DO UPDATE SET
           title = EXCLUDED.title,
           body_md = EXCLUDED.body_md,
           state = EXCLUDED.state,
           author_login = EXCLUDED.author_login,
           html_url = EXCLUDED.html_url,
           source_updated_at = EXCLUDED.source_updated_at,
           updated_at = EXCLUDED.updated_at
         WHERE work_items.source_updated_at <= EXCLUDED.source_updated_at
         RETURNING *`,
        [
          input.id,
          input.spaceId,
          input.repoId,
          input.kind,
          input.externalNumber,
          input.title,
          input.bodyMd,
          input.state,
          input.authorLogin,
          input.htmlUrl,
          input.sourceUpdatedAt,
          input.now,
        ],
      );
      if (rows[0]) return { item: toWorkItem(rows[0] as Record<string, unknown>), applied: true };
      // 条件更新没有命中：库内是更新的版本，原样返回
      const { rows: current } = await q.query(
        'SELECT * FROM work_items WHERE repo_id = $1 AND kind = $2 AND external_number = $3',
        [input.repoId, input.kind, input.externalNumber],
      );
      return { item: toWorkItem(current[0] as Record<string, unknown>), applied: false };
    },
    async findById(id) {
      const { rows } = await q.query('SELECT * FROM work_items WHERE id = $1', [id]);
      return rows[0] ? toWorkItem(rows[0] as Record<string, unknown>) : null;
    },
    async findByKey(repoId, kind, externalNumber) {
      const { rows } = await q.query(
        'SELECT * FROM work_items WHERE repo_id = $1 AND kind = $2 AND external_number = $3',
        [repoId, kind, externalNumber],
      );
      return rows[0] ? toWorkItem(rows[0] as Record<string, unknown>) : null;
    },
    async list(spaceId, opts) {
      const { rows } = await q.query(
        `SELECT * FROM work_items
          WHERE space_id = $1
            AND ($2::text IS NULL OR kind = $2)
            AND ($3::text IS NULL OR state = $3)
            AND ($4::uuid IS NULL OR repo_id = $4)
            AND ($5::timestamptz IS NULL OR updated_at < $5::timestamptz)
          ORDER BY updated_at DESC
          LIMIT $6`,
        [
          spaceId,
          opts.kind ?? null,
          opts.state ?? null,
          opts.repoId ?? null,
          opts.before ?? null,
          opts.limit,
        ],
      );
      return rows.map((r) => toWorkItem(r as Record<string, unknown>));
    },
    async setLinkedPage(id, pageId, at) {
      const { rows } = await q.query(
        'UPDATE work_items SET linked_page_id = $2, updated_at = $3 WHERE id = $1 RETURNING *',
        [id, pageId, at],
      );
      return toWorkItem(rows[0] as Record<string, unknown>);
    },
  };

  const workItemComments: WorkItemCommentsRepo = {
    async addIfAbsent(input) {
      const { rows } = await q.query(
        `INSERT INTO work_item_comments (id, work_item_id, external_id, author_login, body_md, html_url, source_created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (work_item_id, external_id) DO NOTHING
         RETURNING *`,
        [
          input.id,
          input.workItemId,
          input.externalId,
          input.authorLogin,
          input.bodyMd,
          input.htmlUrl,
          input.sourceCreatedAt,
        ],
      );
      if (rows[0]) {
        return { comment: toWorkItemComment(rows[0] as Record<string, unknown>), created: true };
      }
      const { rows: existing } = await q.query(
        'SELECT * FROM work_item_comments WHERE work_item_id = $1 AND external_id = $2',
        [input.workItemId, input.externalId],
      );
      return {
        comment: toWorkItemComment(existing[0] as Record<string, unknown>),
        created: false,
      };
    },
    async listByItem(workItemId, limit) {
      const { rows } = await q.query(
        'SELECT * FROM work_item_comments WHERE work_item_id = $1 ORDER BY source_created_at ASC LIMIT $2',
        [workItemId, limit],
      );
      return rows.map((r) => toWorkItemComment(r as Record<string, unknown>));
    },
  };

  const webhookEvents: WebhookEventsRepo = {
    async recordIfNew(input) {
      const { rows } = await q.query(
        `INSERT INTO webhook_events (id, provider, event_key, event_type, received_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (provider, event_key) DO NOTHING
         RETURNING id`,
        [input.id, input.provider, input.eventKey, input.eventType, input.at],
      );
      return rows.length > 0;
    },
  };

  return {
    users,
    principals,
    tokens,
    spaces,
    members,
    pages,
    versions,
    grants,
    suggestions,
    repos,
    audit,
    giteeTokens,
    collab,
    workItems,
    workItemComments,
    webhookEvents,
  };
}

export function createPostgresDb(connectionString: string): Db {
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  const ports = createPorts(pool);

  return {
    ports,
    async tx(fn) {
      const client: PoolClient = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(createPorts(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

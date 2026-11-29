import { AppError } from '@colla/shared';
import type { z, ZodTypeAny } from 'zod';
import type { Db } from './persistence/ports.js';
import type { AppConfig } from './config.js';
import { AuthService } from './services/auth.service.js';
import { AccessService } from './services/access.service.js';
import { SpaceService } from './services/space.service.js';
import { PageService } from './services/page.service.js';
import { RepoService, type GiteeRepoSource } from './services/repo.service.js';
import { BotService } from './services/bot.service.js';
import { AuditService } from './services/audit.service.js';
import { GiteeService } from './services/gitee.service.js';
import { WebhookService } from './services/webhook.service.js';
import { WorkItemService } from './services/work-item.service.js';
import { CollabRegistry } from './collab/registry.js';
import { CollabService } from './collab/collab.service.js';
import { createMemoryDb } from './persistence/memory.js';
import { createPostgresDb } from './persistence/postgres.js';

export interface Container {
  config: AppConfig;
  db: Db;
  auth: AuthService;
  access: AccessService;
  spaces: SpaceService;
  pages: PageService;
  repos: RepoService;
  bots: BotService;
  audit: AuditService;
  webhooks: WebhookService;
  workItems: WorkItemService;
  gitee: GiteeService | null;
  collab: CollabService;
  collabRegistry: CollabRegistry;
}

/** 组合根：显式构造依赖，测试里可以替换 db / gitee */
export function createContainer(
  config: AppConfig,
  overrides: { db?: Db; gitee?: GiteeService | null; collabRecheckMs?: number } = {},
): Container {
  const db =
    overrides.db ??
    (config.persistence === 'memory'
      ? createMemoryDb()
      : createPostgresDb(requireDatabaseUrl(config)));

  const access = new AccessService(db);
  const auth = new AuthService(db, config);
  const collabRegistry = new CollabRegistry();
  const gitee =
    overrides.gitee !== undefined
      ? overrides.gitee
      : config.gitee
        ? new GiteeService(config.gitee)
        : null;
  const allowedUrlHosts = [
    ...new Set(['gitee.com', ...(config.gitee ? [new URL(config.gitee.oauthBase).hostname] : [])]),
  ];
  const giteeSource: GiteeRepoSource | null = gitee
    ? {
        async listRepos(principalId, page) {
          const token = await auth.loadGiteeToken(principalId);
          return token ? gitee.listRepos(token, page, 50) : null;
        },
      }
    : null;

  return {
    config,
    db,
    auth,
    access,
    spaces: new SpaceService(db, access),
    pages: new PageService(db, access, collabRegistry),
    repos: new RepoService(db, access, giteeSource),
    bots: new BotService(db, access),
    audit: new AuditService(db),
    webhooks: new WebhookService(db, allowedUrlHosts),
    workItems: new WorkItemService(db, access),
    gitee,
    collab: new CollabService(db, access, config, collabRegistry, overrides.collabRecheckMs),
    collabRegistry,
  };
}

function requireDatabaseUrl(config: AppConfig): string {
  if (!config.databaseUrl) {
    throw new Error('COLLA_PERSISTENCE=postgres 时必须提供 DATABASE_URL');
  }
  return config.databaseUrl;
}

export function parse<S extends ZodTypeAny>(schema: S, payload: unknown): z.output<S> {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw AppError.validation(
      '参数不合法',
      result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

export const CONTAINER = Symbol('COLLA_CONTAINER');

import {
  AppError,
  type Principal,
  type RepoBatchImportInput,
  type RepoRegisterInput,
  type RepoUpdateInput,
} from '@colla/shared';
import type { Db } from '../persistence/ports.js';
import { AccessService } from './access.service.js';
import { appendAudit } from './audit.service.js';
import type { RequestMeta } from './space.service.js';

export interface GiteeRepoCandidate {
  fullName: string;
  name: string;
  description: string | null;
  defaultBranch: string;
}

/** 以「当前用户自己的 Gitee 令牌」拉仓库列表；没有令牌返回 null */
export interface GiteeRepoSource {
  listRepos(principalId: string, page: number): Promise<GiteeRepoCandidate[] | null>;
}

export class RepoService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly giteeSource: GiteeRepoSource | null = null,
  ) {}

  /**
   * 批量导入候选：只允许人类用户，用其本人令牌拉取，并标注哪些已登记。
   * Bot / MCP 没有 Gitee 令牌，也不应触发对 Gitee 的外联。
   */
  async listGiteeCandidates(principal: Principal, spaceId: string, page: number) {
    await this.access.requireSpace(principal, spaceId, 'repo.create');
    if (principal.type !== 'human') throw AppError.forbidden('仅人类用户可从 Gitee 导入仓库');
    if (!this.giteeSource) throw new AppError('upstream_failed', '尚未配置 Gitee');

    const candidates = await this.giteeSource.listRepos(principal.id, page);
    if (candidates === null) {
      throw new AppError('conflict', '尚未获得 Gitee 授权，请退出后重新用 Gitee 登录');
    }
    const registered = new Set(
      (await this.db.ports.repos.listBySpace(spaceId)).map((r) => r.giteeFullName.toLowerCase()),
    );
    return {
      page,
      hasMore: candidates.length >= 50,
      repos: candidates.map((c) => ({
        ...c,
        registered: registered.has(c.fullName.toLowerCase()),
      })),
    };
  }

  async list(principal: Principal, spaceId: string) {
    await this.access.requireSpace(principal, spaceId, 'repo.read');
    return this.db.ports.repos.listBySpace(spaceId);
  }

  async register(
    principal: Principal,
    spaceId: string,
    input: RepoRegisterInput,
    meta: RequestMeta,
  ) {
    await this.access.requireSpace(principal, spaceId, 'repo.create');
    if (input.ownerPrincipalId) {
      const member = await this.db.ports.members.get(spaceId, input.ownerPrincipalId);
      if (!member) throw AppError.validation('负责人必须是空间成员');
    }
    const now = new Date().toISOString();
    return this.db.tx(async (ports) => {
      const repo = await ports.repos.upsert({
        id: crypto.randomUUID(),
        spaceId,
        giteeFullName: input.giteeFullName,
        name: input.name ?? input.giteeFullName.split('/')[1] ?? input.giteeFullName,
        description: input.description ?? null,
        responsibility: input.responsibility,
        ownerPrincipalId: input.ownerPrincipalId ?? null,
        localRun: input.localRun ?? null,
        conventions: input.conventions ?? null,
        forbidden: input.forbidden ?? null,
        defaultBranch: input.defaultBranch,
        createdAt: now,
        updatedAt: now,
      });
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'repo.register',
        targetType: 'repo',
        targetId: repo.id,
        metadata: { giteeFullName: input.giteeFullName },
        ...meta,
      });
      return repo;
    });
  }

  async batchImport(
    principal: Principal,
    spaceId: string,
    input: RepoBatchImportInput,
    meta: RequestMeta,
  ) {
    await this.access.requireSpace(principal, spaceId, 'repo.create');
    const now = new Date().toISOString();
    return this.db.tx(async (ports) => {
      const created = [];
      for (const item of input.repos) {
        // 已登记的仓库不覆盖：批量导入只补缺，避免冲掉人工维护的职责与禁区
        const existing = await ports.repos.findByFullName(spaceId, item.giteeFullName);
        if (existing) {
          created.push(existing);
          continue;
        }
        const repo = await ports.repos.upsert({
          id: crypto.randomUUID(),
          spaceId,
          giteeFullName: item.giteeFullName,
          name: item.name ?? item.giteeFullName.split('/')[1] ?? item.giteeFullName,
          description: item.description ?? null,
          // 批量导入只填骨架，职责由负责人后续补全
          responsibility: item.responsibility?.trim() || '待补充：职责与在研系统中的位置',
          ownerPrincipalId: null,
          localRun: null,
          conventions: null,
          forbidden: null,
          defaultBranch: item.defaultBranch ?? 'main',
          createdAt: now,
          updatedAt: now,
        });
        created.push(repo);
      }
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'repo.register',
        targetType: 'repo',
        targetId: null,
        metadata: {
          batch: true,
          count: created.length,
          names: input.repos.map((r) => r.giteeFullName),
        },
        ...meta,
      });
      return created;
    });
  }

  async update(principal: Principal, repoId: string, input: RepoUpdateInput, meta: RequestMeta) {
    const repo = await this.db.ports.repos.findById(repoId);
    if (!repo) throw AppError.notFound('仓库不存在');
    await this.access.requireSpace(principal, repo.spaceId, 'repo.update');

    const now = new Date().toISOString();
    return this.db.tx(async (ports) => {
      const updated = await ports.repos.update(repoId, {
        ...input,
        updatedAt: now,
      });
      await appendAudit(ports, {
        spaceId: repo.spaceId,
        actor: principal,
        action: 'repo.update',
        targetType: 'repo',
        targetId: repoId,
        metadata: { fields: Object.keys(input) },
        ...meta,
      });
      return updated;
    });
  }

  async remove(principal: Principal, repoId: string, meta: RequestMeta): Promise<void> {
    const repo = await this.db.ports.repos.findById(repoId);
    if (!repo) throw AppError.notFound('仓库不存在');
    await this.access.requireSpace(principal, repo.spaceId, 'repo.delete');
    await this.db.tx(async (ports) => {
      await ports.repos.remove(repoId);
      await appendAudit(ports, {
        spaceId: repo.spaceId,
        actor: principal,
        action: 'repo.delete',
        targetType: 'repo',
        targetId: repoId,
        metadata: { giteeFullName: repo.giteeFullName },
        ...meta,
      });
    });
  }

  /** 生成给 Agent 读的仓库地图（Markdown），MCP 的 get_repo_map 直接用 */
  async repoMap(principal: Principal, spaceId: string): Promise<string> {
    const { space } = await this.access.requireSpace(principal, spaceId, 'repo.read');
    const repos = await this.db.ports.repos.listBySpace(spaceId);
    if (repos.length === 0) {
      return `# ${space.name} · 仓库地图\n\n尚未登记仓库。请在 Colla 中补充每个仓库的职责、负责人、本地运行方式与禁区。`;
    }
    const lines: string[] = [`# ${space.name} · 仓库地图`, '', `共 ${repos.length} 个仓库。`, ''];
    for (const repo of repos) {
      lines.push(`## ${repo.giteeFullName}${repo.archived ? '（已归档）' : ''}`);
      lines.push(`- 职责：${repo.responsibility}`);
      lines.push(`- 默认分支：${repo.defaultBranch}`);
      if (repo.localRun) lines.push(`- 本地运行：${repo.localRun}`);
      if (repo.conventions) lines.push(`- 规范：${repo.conventions}`);
      if (repo.forbidden) lines.push(`- 禁区：${repo.forbidden}`);
      lines.push('');
    }
    return lines.join('\n');
  }
}

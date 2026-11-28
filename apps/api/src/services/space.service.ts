import {
  AppError,
  sanitizeRichText,
  type Principal,
  type Space,
  type SpaceCreateInput,
  type SpaceRole,
  type SpaceUpdateInput,
  type SpaceTemplate,
} from '@colla/shared';
import type { Db, RepoPorts } from '../persistence/ports.js';
import { AccessService } from './access.service.js';
import { appendAudit } from './audit.service.js';

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}

interface TemplatePage {
  title: string;
  contentHtml: string;
  children?: TemplatePage[];
}

const TEMPLATES: Record<SpaceTemplate, TemplatePage[]> = {
  blank: [
    {
      title: '首页',
      contentHtml: '<h1>首页</h1><p>从这里开始：写下这个空间的目标、负责人和边界。</p>',
    },
  ],
  'agent-handbook': [
    {
      title: 'Agent 手册',
      contentHtml:
        '<h1>Agent 手册</h1><p>给人和 AI 共用的开工须知。Agent 在动手前必须先读本页。</p>' +
        '<h2>开工前必读</h2><ul><li>当前迭代目标与验收标准</li><li>不可触碰的模块与文件</li><li>必须运行的测试与命令</li></ul>' +
        '<h2>提交流程</h2><ol><li>先读仓库地图与相关 ADR</li><li>改动前在需求或 Issue 下留言</li><li>提交 PR 并附验证方式</li></ol>',
    },
    {
      title: '上下文与约束',
      contentHtml:
        '<h1>上下文与约束</h1><h2>技术约束</h2><p>列出必须遵守的技术决定（框架、版本、部署方式）。</p>' +
        '<h2>业务约束</h2><p>列出合规、数据、权限上的硬约束。</p><h2>禁区</h2><p>明确写下"不许做"的事，AI 会照做。</p>',
    },
    {
      title: '常用命令',
      contentHtml:
        '<h1>常用命令</h1><pre><code class="language-bash">pnpm install\npnpm test\n</code></pre><p>补充本地启动、迁移、发布命令。</p>',
    },
  ],
  'repo-map': [
    {
      title: '仓库地图',
      contentHtml:
        '<h1>仓库地图</h1><p>每个仓库登记：职责、负责人、本地运行方式、规范、禁区。Agent 靠这张图定位代码。</p>' +
        '<h2>登记要求</h2><ul><li>职责一句话说清"这个仓库为谁解决什么问题"</li><li>负责人必须真实存在</li><li>禁区要写具体路径与操作</li></ul>',
    },
  ],
  adr: [
    {
      title: 'ADR 决策库',
      contentHtml:
        '<h1>ADR 决策库</h1><p>记录"为什么这样做"。每条决策一个页面，状态为 proposed / accepted / superseded。</p>',
    },
    {
      title: 'ADR 模板',
      contentHtml:
        '<h1>ADR-000 决策标题</h1><h2>背景</h2><p></p><h2>决策</h2><p></p><h2>备选方案</h2><ul><li></li></ul>' +
        '<h2>后果</h2><p>正面：<br>负面：</p><h2>状态</h2><p>proposed</p>',
    },
  ],
  runbook: [
    {
      title: 'Runbook 索引',
      contentHtml:
        '<h1>Runbook 索引</h1><p>把"出事时怎么做"沉淀成可执行步骤，而不是散落在聊天记录里。</p>' +
        '<h2>收录范围</h2><ul><li>发布与回滚</li><li>故障排查</li><li>数据修复</li></ul>',
    },
  ],
};

function slugify(title: string): string {
  const base = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || `p-${crypto.randomUUID().slice(0, 6)}`;
}

export class SpaceService {
  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
  ) {}

  async list(principal: Principal) {
    const spaces = await this.db.ports.spaces.listForPrincipal(principal.id);
    if (principal.isPlatformAdmin && principal.type === 'human') {
      // 平台管理员即使不是成员也要能看到空间清单，否则无法排障。
      // 非成员空间 role 标记为 'owner'（与 AccessService 的管理员覆盖一致）。
      const mine = new Set(spaces.map((s) => s.id));
      const all = await this.db.ports.spaces.listAll();
      const rest = all
        .filter((s) => !mine.has(s.id))
        .map((s) => ({ ...s, role: 'owner' as SpaceRole }));
      return [...spaces, ...rest].sort((a, b) => a.name.localeCompare(b.name));
    }
    return spaces;
  }

  async get(principal: Principal, spaceId: string): Promise<Space> {
    const { space } = await this.access.requireSpace(principal, spaceId, 'space.read');
    return space;
  }

  async create(principal: Principal, input: SpaceCreateInput, meta: RequestMeta): Promise<Space> {
    if (principal.type !== 'human') {
      throw AppError.forbidden('Bot 不能新建空间');
    }
    const existing = await this.db.ports.spaces.findByKey(input.key);
    if (existing) throw AppError.conflict('空间标识已被占用');

    const now = new Date().toISOString();
    const spaceId = crypto.randomUUID();

    return this.db.tx(async (ports) => {
      const space = await ports.spaces.create({
        id: spaceId,
        key: input.key,
        name: input.name,
        description: input.description ?? null,
        template: input.template,
        ownerPrincipalId: principal.id,
        createdAt: now,
        updatedAt: now,
      });
      await ports.members.upsert({
        spaceId,
        principalId: principal.id,
        role: 'owner',
        createdAt: now,
      });
      await this.seedTemplate(ports, spaceId, principal, input.template, now);
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'space.create',
        targetType: 'space',
        targetId: spaceId,
        metadata: { key: input.key, template: input.template },
        ...meta,
      });
      return space;
    });
  }

  private async seedTemplate(
    ports: RepoPorts,
    spaceId: string,
    principal: Principal,
    template: SpaceTemplate,
    now: string,
  ): Promise<void> {
    const pages = TEMPLATES[template] ?? TEMPLATES.blank;
    let order = 0;
    for (const seed of pages) {
      const slug = slugify(seed.title);
      const pageId = crypto.randomUUID();
      await ports.pages.create({
        id: pageId,
        spaceId,
        parentId: null,
        title: seed.title,
        slug,
        contentHtml: sanitizeRichText(seed.contentHtml),
        visibility: 'space',
        sortOrder: order++,
        version: 1,
        createdByPrincipalId: principal.id,
        createdAt: now,
        updatedAt: now,
      });
      await ports.versions.create({
        id: crypto.randomUUID(),
        pageId,
        version: 1,
        title: seed.title,
        contentHtml: sanitizeRichText(seed.contentHtml),
        authorPrincipalId: principal.id,
        authorType: principal.type,
        changeNote: '空间模板初始化',
        createdAt: now,
      });
    }
  }

  async update(
    principal: Principal,
    spaceId: string,
    input: SpaceUpdateInput,
    meta: RequestMeta,
  ): Promise<Space> {
    await this.access.requireSpace(principal, spaceId, 'space.update');
    const updatedAt = new Date().toISOString();
    return this.db.tx(async (ports) => {
      const space = await ports.spaces.update(spaceId, {
        name: input.name,
        description: input.description,
        updatedAt,
      });
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'space.update',
        targetType: 'space',
        targetId: spaceId,
        metadata: { fields: Object.keys(input) },
        ...meta,
      });
      return space;
    });
  }

  async remove(principal: Principal, spaceId: string, meta: RequestMeta): Promise<void> {
    await this.access.requireSpace(principal, spaceId, 'space.delete');
    const now = new Date().toISOString();
    await this.db.tx(async (ports) => {
      await ports.spaces.softDelete(spaceId, now);
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'space.delete',
        targetType: 'space',
        targetId: spaceId,
        ...meta,
      });
    });
  }

  async members(principal: Principal, spaceId: string) {
    await this.access.requireSpace(principal, spaceId, 'space.read');
    return this.db.ports.members.list(spaceId);
  }

  async setMember(
    principal: Principal,
    spaceId: string,
    targetPrincipalId: string,
    role: Exclude<SpaceRole, 'owner'>,
    meta: RequestMeta,
  ) {
    const { role: actorRole } = await this.access.requireSpace(
      principal,
      spaceId,
      'space.member.manage',
    );
    const target = await this.db.ports.principals.findById(targetPrincipalId);
    if (!target) throw AppError.notFound('成员不存在');
    if (actorRole === 'admin' && role === 'admin') {
      throw AppError.forbidden('admin 不能授予他人 admin');
    }
    const now = new Date().toISOString();
    return this.db.tx(async (ports) => {
      const existing = await ports.members.get(spaceId, targetPrincipalId);
      if (existing?.role === 'owner') {
        throw AppError.forbidden('不能修改空间所有者');
      }
      await ports.members.upsert({
        spaceId,
        principalId: targetPrincipalId,
        role,
        createdAt: existing?.createdAt ?? now,
      });
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: existing ? 'space.member.update' : 'space.member.add',
        targetType: 'principal',
        targetId: targetPrincipalId,
        metadata: { role, previousRole: existing?.role ?? null },
        ...meta,
      });
      return ports.members.list(spaceId);
    });
  }

  async removeMember(
    principal: Principal,
    spaceId: string,
    targetPrincipalId: string,
    meta: RequestMeta,
  ) {
    await this.access.requireSpace(principal, spaceId, 'space.member.manage');
    const existing = await this.db.ports.members.get(spaceId, targetPrincipalId);
    if (!existing) throw AppError.notFound('成员不存在');
    if (existing.role === 'owner') throw AppError.forbidden('不能移除空间所有者');

    await this.db.tx(async (ports) => {
      await ports.members.remove(spaceId, targetPrincipalId);
      await appendAudit(ports, {
        spaceId,
        actor: principal,
        action: 'space.member.remove',
        targetType: 'principal',
        targetId: targetPrincipalId,
        metadata: { role: existing.role },
        ...meta,
      });
    });
  }
}

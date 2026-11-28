import { createHash } from 'node:crypto';
import { Hocuspocus } from '@hocuspocus/server';
import { AppError, canPageOn, sanitizeRichText, type Principal } from '@colla/shared';
import { collabDocumentName, findUnsupportedTags, pageIdFromDocumentName } from '@colla/editor';
import { htmlToYDoc, yDocToHtml } from '@colla/editor/server';
import * as Y from 'yjs';
import type { AppConfig } from '../config.js';
import { TokenSigner } from '../common/crypto.js';
import type { Db } from '../persistence/ports.js';
import { AccessService } from '../services/access.service.js';
import { appendAudit } from '../services/audit.service.js';
import type { CollabRegistry } from './registry.js';

const TOKEN_TTL_SECONDS = 120;
/** 连接建立后，每隔这么久重新校验一次权限；撤权最迟这个时间内生效 */
const RECHECK_INTERVAL_MS = 15_000;
const MAX_HTML_LENGTH = 200_000;

export interface CollabContext {
  principalId: string;
  pageId: string;
  spaceId: string;
  displayName: string;
  checkedAt: number;
}

export interface CollabTokenResponse {
  token: string;
  documentName: string;
  mode: 'edit' | 'read';
  url: string;
  expiresInSeconds: number;
}

function toWsUrl(apiBaseUrl: string): string {
  const url = new URL(apiBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/collab';
  url.search = '';
  return url.toString();
}

export class CollabService {
  private readonly signer: TokenSigner;
  /** 文档载入时对应的页面版本；落盘时用来发现"别处改过正文" */
  private readonly loadedVersions = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly access: AccessService,
    private readonly config: AppConfig,
    private readonly registry: CollabRegistry,
    private readonly recheckIntervalMs: number = RECHECK_INTERVAL_MS,
  ) {
    // 协同令牌与登录会话使用不同的派生密钥，二者永远不能互相冒充
    const key = createHash('sha256').update(`colla-collab-v1:${config.jwtSecret}`).digest('base64');
    this.signer = new TokenSigner(key);
  }

  /** 签发某页的协同令牌：短期、绑定文档名、只携带"意图"，真正的权限在连接时再算 */
  async issueToken(principal: Principal, pageId: string): Promise<CollabTokenResponse> {
    if (principal.type !== 'human') {
      throw AppError.forbidden('Bot 不使用协同通道，请通过建议接口提交修改');
    }
    const { page, pageRole } = await this.access.requirePage(principal, pageId, 'page.read');

    const unsupported = findUnsupportedTags(page.contentHtml);
    if (unsupported.length > 0) {
      throw AppError.conflict(
        `该页面包含协同编辑器暂不支持的格式（${unsupported.join('、')}），请使用普通编辑，避免内容丢失`,
      );
    }

    const mode = canPageOn(pageRole, 'page.write') ? 'edit' : 'read';
    const documentName = collabDocumentName(pageId);
    const token = this.signer.sign(
      { sub: principal.id, typ: principal.type, aud: documentName, mode },
      TOKEN_TTL_SECONDS,
    );
    return {
      token,
      documentName,
      mode,
      url: toWsUrl(this.config.apiBaseUrl),
      expiresInSeconds: TOKEN_TTL_SECONDS,
    };
  }

  createServer(): Hocuspocus<CollabContext> {
    const server = new Hocuspocus<CollabContext>({
      name: 'colla-collab',
      quiet: true,
      timeout: 30_000,
      authenticationTimeout: 10_000,
      debounce: 5_000,
      maxDebounce: 30_000,
      // 最后一个人离开就立刻落盘并卸载，避免脏数据长时间滞留内存
      unloadImmediately: true,
      maxUnauthenticatedQueueSize: 64 * 1024,
      maxUnauthenticatedQueueMessages: 50,
      maxPendingDocuments: 2,

      onAuthenticate: async (data) => {
        const pageId = pageIdFromDocumentName(data.documentName);
        if (!pageId) throw new Error('forbidden');

        const payload = this.signer.verify(data.token ?? '');
        if (!payload || payload.aud !== data.documentName || payload.typ !== 'human') {
          throw new Error('forbidden');
        }
        if (payload.mode !== 'edit' && payload.mode !== 'read') throw new Error('forbidden');

        const principal = await this.db.ports.principals.findById(payload.sub);
        if (!principal) throw new Error('forbidden');

        // 令牌只表达意图；是否真能写，以连接这一刻的权限为准
        const { page, pageRole } = await this.access.requirePage(principal, pageId, 'page.read');
        const canEdit = payload.mode === 'edit' && canPageOn(pageRole, 'page.write');
        data.connectionConfig.readOnly = !canEdit;

        return {
          principalId: principal.id,
          pageId,
          spaceId: page.spaceId,
          displayName: principal.displayName,
          checkedAt: Date.now(),
        } satisfies CollabContext;
      },

      onLoadDocument: async (data) => {
        const pageId = pageIdFromDocumentName(data.documentName);
        if (!pageId) throw new Error('forbidden');
        const page = await this.db.ports.pages.findById(pageId);
        if (!page) throw new Error('not found');
        if (findUnsupportedTags(page.contentHtml).length > 0) {
          throw new Error('unsupported content');
        }

        this.loadedVersions.set(data.documentName, page.version);

        // 缓存的 Yjs 状态只在"渲染结果与正文完全一致"时才信任，否则从正文重新播种
        const saved = await this.db.ports.collab.get(pageId);
        if (saved) {
          try {
            const probe = new Y.Doc();
            Y.applyUpdate(probe, saved);
            if (sanitizeRichText(yDocToHtml(probe)) === page.contentHtml) return saved;
          } catch {
            // 状态损坏：忽略并重新播种
          }
        }
        return Y.encodeStateAsUpdate(htmlToYDoc(page.contentHtml));
      },

      beforeHandleMessage: async (data) => {
        const ctx = data.context;
        if (Date.now() - ctx.checkedAt < this.recheckIntervalMs) return;
        ctx.checkedAt = Date.now();

        const principal = await this.db.ports.principals.findById(ctx.principalId);
        if (!principal) throw new Error('forbidden');
        // 失去读权限 / 页面被删：抛错会让 Hocuspocus 关闭这条连接
        const { pageRole } = await this.access.requirePage(principal, ctx.pageId, 'page.read');
        if (!data.connection.readOnly && !canPageOn(pageRole, 'page.write')) {
          data.connection.readOnly = true;
        }
      },

      // 在线用户名以服务端为准，客户端自报的名字不可信
      beforeHandleAwareness: async (data) => {
        const ctx = data.context as CollabContext | undefined;
        if (!ctx) return;
        for (const state of data.states.values()) {
          const user = (state as { user?: Record<string, unknown> }).user;
          if (user && typeof user === 'object') {
            user.name = ctx.displayName;
            // 颜色会被拼进其他人浏览器的样式里，只接受 #rrggbb
            if (typeof user.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(user.color)) {
              user.color = '#5b8def';
            }
          }
        }
      },

      onStoreDocument: async (data) => {
        const ctx = data.lastContext;
        if (!ctx?.principalId) return;
        const pageId = pageIdFromDocumentName(data.documentName);
        if (!pageId) return;
        await this.persist(data.documentName, pageId, ctx, data.document);
      },

      afterUnloadDocument: async (data) => {
        this.loadedVersions.delete(data.documentName);
      },
    });
    this.registry.attach(server);
    return server;
  }

  private async persist(
    documentName: string,
    pageId: string,
    ctx: CollabContext,
    doc: Y.Doc,
  ): Promise<void> {
    const page = await this.db.ports.pages.findById(pageId);
    if (!page) return;

    const loaded = this.loadedVersions.get(documentName);
    if (loaded !== undefined && loaded !== page.version) {
      // 载入之后正文被别处改过。REST 写入已被互斥拦住，走到这里说明有未预期的写入路径：宁可不落盘也不覆盖
      console.error(`[collab] 页面 ${pageId} 版本已变化（${loaded} → ${page.version}），放弃本次落盘`);
      return;
    }

    const principal = await this.db.ports.principals.findById(ctx.principalId);
    if (!principal) return;
    try {
      // 最后一位编辑者此刻必须仍有写权限；否则不以其名义落盘
      await this.access.requirePage(principal, pageId, 'page.write');
    } catch {
      return;
    }

    let html: string;
    try {
      // Yjs 内容来自客户端，不可信：先按 schema 渲染，再过一遍服务端白名单
      html = sanitizeRichText(yDocToHtml(doc));
    } catch (error) {
      console.error(`[collab] 页面 ${pageId} 的协同内容无法渲染，放弃本次落盘`, error);
      return;
    }
    if (html.length > MAX_HTML_LENGTH) {
      console.error(`[collab] 页面 ${pageId} 内容超过 200KB 上限，放弃本次落盘`);
      return;
    }

    const state = Y.encodeStateAsUpdate(doc);
    const now = new Date().toISOString();

    if (html === page.contentHtml) {
      await this.db.ports.collab.put(pageId, state, now);
      return;
    }

    const nextVersion = page.version + 1;
    await this.db.tx(async (ports) => {
      await ports.versions.create({
        id: crypto.randomUUID(),
        pageId,
        version: nextVersion,
        title: page.title,
        contentHtml: html,
        authorPrincipalId: principal.id,
        authorType: principal.type,
        changeNote: '协同编辑',
        createdAt: now,
      });
      await ports.pages.update(pageId, {
        contentHtml: html,
        version: nextVersion,
        updatedByPrincipalId: principal.id,
        updatedAt: now,
      });
      await ports.collab.put(pageId, state, now);
      await appendAudit(ports, {
        spaceId: page.spaceId,
        actor: principal,
        action: 'page.update',
        targetType: 'page',
        targetId: pageId,
        metadata: { fromVersion: page.version, toVersion: nextVersion, collab: true },
        ip: null,
        userAgent: 'collab',
      });
    });
    this.loadedVersions.set(documentName, nextVersion);
  }
}

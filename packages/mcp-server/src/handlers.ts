import type { CollaClient } from './client.js';
import { renderOutline } from './tree.js';

export interface ToolText {
  // MCP SDK 的 CallToolResult 带索引签名，这里保持一致
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

const ok = (text: string): ToolText => ({ content: [{ type: 'text', text }] });
const fail = (text: string): ToolText => ({
  content: [{ type: 'text', text }],
  isError: true,
});

/**
 * 工具实现与传输层分离，便于单测。
 * 一期全部只读：Agent 拿上下文，写入回落到平台 UI / API 并走人工确认。
 */
export function createHandlers(client: CollaClient) {
  return {
    async list_spaces(): Promise<ToolText> {
      try {
        const spaces = await client.listSpaces();
        if (spaces.length === 0)
          return ok('当前令牌不属于任何空间。请在 Colla 中把该 Bot 加入空间。');
        return ok(
          spaces
            .map((s) => `- ${s.name}（key=${s.key}，id=${s.id}，模板=${s.template}）`)
            .join('\n'),
        );
      } catch (error) {
        return fail((error as Error).message);
      }
    },

    async get_space_overview(input: { spaceId: string }): Promise<ToolText> {
      try {
        const [space, pages, repos] = await Promise.all([
          client.getSpace(input.spaceId),
          client.listPages(input.spaceId),
          client.listRepos(input.spaceId),
        ]);
        const lines = [
          `# ${space.name}（key=${space.key}）`,
          space.description ?? '',
          '',
          '## 页面大纲',
          pages.length ? renderOutline(pages) : '（暂无页面）',
          '',
          '## 仓库',
          repos.length
            ? repos.map((r) => `- ${r.giteeFullName}：${r.responsibility}`).join('\n')
            : '（暂无登记仓库）',
        ];
        return ok(lines.join('\n').trim());
      } catch (error) {
        return fail((error as Error).message);
      }
    },

    async get_repo_map(input: { spaceId: string }): Promise<ToolText> {
      try {
        return ok(await client.repoMap(input.spaceId));
      } catch (error) {
        return fail((error as Error).message);
      }
    },

    async search_pages(input: { spaceId: string; query: string }): Promise<ToolText> {
      try {
        const hits = await client.search(input.spaceId, input.query);
        if (hits.length === 0) return ok('没有匹配的页面。');
        return ok(hits.map((h) => `- ${h.title}（id=${h.pageId}）\n  ${h.snippet}`).join('\n'));
      } catch (error) {
        return fail((error as Error).message);
      }
    },

    async get_page(input: { pageId: string }): Promise<ToolText> {
      try {
        const page = await client.getPage(input.pageId);
        return ok(
          `# ${page.title}\n\n版本 v${page.version}，最后更新 ${page.updatedAt}\n\n${page.contentText ?? ''}`,
        );
      } catch (error) {
        return fail((error as Error).message);
      }
    },
  };
}

export type Handlers = ReturnType<typeof createHandlers>;

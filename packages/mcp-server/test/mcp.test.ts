import { describe, expect, it } from 'vitest';
import { flattenTree, renderOutline } from '../src/tree.js';
import { createHandlers } from '../src/handlers.js';
import type { CollaClient } from '../src/client.js';

describe('页面树', () => {
  const pages = [
    { id: 'b', title: '子页 B', parentId: 'a', sortOrder: 2 },
    { id: 'a', title: '根 A', parentId: null, sortOrder: 1 },
    { id: 'c', title: '子页 C', parentId: 'a', sortOrder: 1 },
    { id: 'd', title: '根 D', parentId: null, sortOrder: 2 },
  ];

  it('按 parentId 与 sortOrder 还原层级', () => {
    const flat = flattenTree(pages);
    expect(flat.map((x) => [x.page.id, x.depth])).toEqual([
      ['a', 0],
      ['c', 1],
      ['b', 1],
      ['d', 0],
    ]);
  });

  it('父节点缺失时按根节点处理，不丢页面', () => {
    const flat = flattenTree([{ id: 'x', title: '孤儿', parentId: 'missing', sortOrder: 0 }]);
    expect(flat).toHaveLength(1);
    expect(flat[0]!.depth).toBe(0);
  });

  it('环状数据不会死循环', () => {
    const flat = flattenTree([
      { id: 'x', title: 'X', parentId: 'y', sortOrder: 0 },
      { id: 'y', title: 'Y', parentId: 'x', sortOrder: 0 },
    ]);
    expect(flat).toHaveLength(2);
  });

  it('大纲带缩进与 id', () => {
    expect(renderOutline(pages)).toContain('  - 子页 C (c)');
  });
});

describe('MCP 工具（只读）', () => {
  function fakeClient(overrides: Partial<Record<keyof CollaClient, unknown>> = {}): CollaClient {
    const base = {
      listSpaces: async () => [
        {
          id: 's1',
          key: 'eng',
          name: '研发',
          description: null,
          template: 'agent-handbook',
        },
      ],
      getSpace: async () => ({
        id: 's1',
        key: 'eng',
        name: '研发',
        description: '团队空间',
        template: 'blank',
      }),
      listPages: async () => [
        {
          id: 'p1',
          spaceId: 's1',
          parentId: null,
          title: 'Agent 手册',
          sortOrder: 0,
        },
      ],
      listRepos: async () => [
        {
          id: 'r1',
          giteeFullName: 'team/api',
          responsibility: 'API',
          defaultBranch: 'main',
          localRun: null,
          conventions: null,
          forbidden: null,
        },
      ],
      repoMap: async () => '# 研发 · 仓库地图\n## team/api',
      search: async () => [{ pageId: 'p1', title: 'Agent 手册', snippet: '开工前必读' }],
      getPage: async () => ({
        id: 'p1',
        title: 'Agent 手册',
        version: 3,
        updatedAt: '2026-11-01T00:00:00.000Z',
        contentText: '正文',
        contentHtml: '<p>正文</p>',
        spaceId: 's1',
        parentId: null,
        visibility: 'space',
        sortOrder: 0,
      }),
      ...overrides,
    };
    return base as unknown as CollaClient;
  }

  it('list_spaces 输出空间名称与 key', async () => {
    const res = await createHandlers(fakeClient()).list_spaces();
    expect(res.isError).toBeUndefined();
    expect(res.content[0]!.text).toContain('研发');
    expect(res.content[0]!.text).toContain('eng');
  });

  it('get_space_overview 汇总页面大纲与仓库职责', async () => {
    const res = await createHandlers(fakeClient()).get_space_overview({
      spaceId: 's1',
    });
    const text = res.content[0]!.text;
    expect(text).toContain('Agent 手册');
    expect(text).toContain('team/api：API');
  });

  it('get_page 返回纯文本与版本', async () => {
    const res = await createHandlers(fakeClient()).get_page({ pageId: 'p1' });
    expect(res.content[0]!.text).toContain('版本 v3');
    expect(res.content[0]!.text).toContain('正文');
  });

  it('API 报错时返回 isError，而不是抛异常', async () => {
    const client = fakeClient({
      listSpaces: async () => {
        throw new Error('COLLA_API_TOKEN 无效或已撤销');
      },
    });
    const res = await createHandlers(client).list_spaces();
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain('无效');
  });

  it('搜索无结果给出明确提示', async () => {
    const client = fakeClient({ search: async () => [] });
    const res = await createHandlers(client).search_pages({
      spaceId: 's1',
      query: '不存在',
    });
    expect(res.content[0]!.text).toContain('没有匹配');
  });
});

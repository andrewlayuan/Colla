import { describe, expect, it } from 'vitest';
import { flattenTree, renderOutline } from '../src/tree.js';
import { createHandlers } from '../src/handlers.js';
import { CollaClient } from '../src/client.js';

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

describe('工作项工具（只读）', () => {
  const item = {
    id: 'w1',
    kind: 'issue',
    externalNumber: 'I1ABCD',
    title: '登录页白屏',
    state: 'open',
    authorLogin: 'alice',
    htmlUrl: 'https://gitee.com/acme/app/issues/I1ABCD',
    repoFullName: 'acme/app',
    updatedAt: '2026-11-28T10:00:00.000Z',
  };

  function fake(overrides: Partial<Record<keyof CollaClient, unknown>> = {}): CollaClient {
    return {
      listWorkItems: async () => [item],
      getWorkItem: async () => ({
        ...item,
        bodyMd: '复现步骤：打开登录页',
        comments: [
          { authorLogin: 'bob', bodyMd: '我也遇到了', sourceCreatedAt: '2026-11-28T10:30:00.000Z' },
        ],
      }),
      ...overrides,
    } as unknown as CollaClient;
  }

  it('list_work_items 输出每条含 kind、编号、标题、状态、仓库与链接', async () => {
    const res = await createHandlers(fake()).list_work_items({ spaceId: 's1' });
    expect(res.isError).toBeUndefined();
    const text = res.content[0]!.text;
    for (const part of [
      'issue',
      'I1ABCD',
      '登录页白屏',
      'open',
      'acme/app',
      'https://gitee.com/acme/app/issues/I1ABCD',
      'id=w1',
    ]) {
      expect(text).toContain(part);
    }
  });

  it('空结果返回"没有匹配的工作项。"', async () => {
    const res = await createHandlers(fake({ listWorkItems: async () => [] })).list_work_items({
      spaceId: 's1',
    });
    expect(res.content[0]!.text).toBe('没有匹配的工作项。');
  });

  it('get_work_item 输出正文与评论，并声明外部内容不可信', async () => {
    const res = await createHandlers(fake()).get_work_item({ spaceId: 's1', itemId: 'w1' });
    const text = res.content[0]!.text;
    expect(text).toContain('复现步骤：打开登录页');
    expect(text).toContain('bob');
    expect(text).toContain('我也遇到了');
    expect(text).toContain('不可信');
  });

  it('客户端抛错时返回 isError', async () => {
    const boom = async () => {
      throw new Error('资源不存在或当前令牌无权访问');
    };
    const h = createHandlers(fake({ listWorkItems: boom, getWorkItem: boom }));
    const a = await h.list_work_items({ spaceId: 's1' });
    const b = await h.get_work_item({ spaceId: 's1', itemId: 'w1' });
    expect(a.isError).toBe(true);
    expect(b.isError).toBe(true);
    expect(b.content[0]!.text).toContain('无权访问');
  });

  it('客户端把 kind/state/limit 编码进查询串，spaceId 只做路径拼接', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return new Response('[]', { status: 200 });
    }) as unknown as typeof fetch;
    const client = new CollaClient('http://api.test/', 'tok', fetchImpl);

    await client.listWorkItems('space-1', { kind: 'pull_request', state: 'a&b=c', limit: 5 });
    await client.listWorkItems('space-1');
    await client.getWorkItem('space-1', 'item-1');

    expect(urls[0]).toBe(
      'http://api.test/api/spaces/space-1/work-items?kind=pull_request&state=a%26b%3Dc&limit=5',
    );
    expect(urls[1]).toBe('http://api.test/api/spaces/space-1/work-items');
    expect(urls[2]).toBe('http://api.test/api/spaces/space-1/work-items/item-1');
  });
});

#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CollaClient } from './client.js';
import { createHandlers } from './handlers.js';

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`[colla-mcp] 缺少环境变量 ${name}`);
    process.exit(1);
  }
  return value;
}

const client = new CollaClient(
  process.env.COLLA_API_BASE_URL ?? 'http://localhost:8080',
  requiredEnv('COLLA_API_TOKEN'),
);
const handlers = createHandlers(client);

const server = new McpServer({
  name: 'colla',
  version: '0.1.0',
});

server.registerTool(
  'list_spaces',
  {
    title: '列出可访问的空间',
    description: '列出当前令牌可访问的 Colla 空间（团队 Wiki + 仓库地图所在的容器）。',
    inputSchema: {},
  },
  async () => handlers.list_spaces(),
);

server.registerTool(
  'get_space_overview',
  {
    title: '空间概览',
    description: '返回空间基本信息、页面大纲与已登记仓库清单。开工前先调用它建立上下文。',
    inputSchema: { spaceId: z.string().uuid().describe('空间 ID') },
  },
  async (args) => handlers.get_space_overview(args),
);

server.registerTool(
  'get_repo_map',
  {
    title: '仓库地图',
    description: '返回 Markdown 形式的仓库地图：每个仓库的职责、负责人、本地运行方式、规范与禁区。',
    inputSchema: { spaceId: z.string().uuid().describe('空间 ID') },
  },
  async (args) => handlers.get_repo_map(args),
);

server.registerTool(
  'search_pages',
  {
    title: '搜索页面',
    description: '在空间内按关键词检索页面标题与正文，返回片段。用于找 ADR、手册与规范。',
    inputSchema: {
      spaceId: z.string().uuid().describe('空间 ID'),
      query: z.string().min(1).max(100).describe('关键词'),
    },
  },
  async (args) => handlers.search_pages(args),
);

server.registerTool(
  'get_page',
  {
    title: '读取页面',
    description: '按页面 ID 读取纯文本内容（HTML 已转纯文本），适合直接喂给模型。',
    inputSchema: { pageId: z.string().uuid().describe('页面 ID') },
  },
  async (args) => handlers.get_page(args),
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(
  '[colla-mcp] 已启动（只读）：list_spaces / get_space_overview / get_repo_map / search_pages / get_page',
);

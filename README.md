# Colla

自建团队协同研发平台。目标只有一个：**统一团队上下文** —— 产品、研发、运营的知识沉淀在一个 Wiki 里，代码仓库与流程登记在 Gitee 上，人和 Agent 读同一份事实。

- 一期：Wiki 为核心（空间 / 页面 / 页面版本 / 空间与页面级权限 / 全文检索）+ Gitee 登录与仓库地图 + 只读 MCP Server
- 二期：需求到代码闭环（Gitee Webhook + Issue/PR 工作项卡片 ✅、协同编辑 ✅；注释与 IM 通知待做）
- 三期：岗位 Bot（分诊 / 执行 / 验证）+ 可验证的验证闭环

设计文档见 `docs/`，关键取舍见 `docs/adr/`。

## 目录

```
apps/
  api/                  NestJS BFF：Gitee OAuth、RBAC、审计、Wiki、仓库、Gitee Webhook、工作项
  web/                  Next.js 前端：空间 / 页面 / 仓库地图 / 工作项
packages/
  editor/               前后端共用的 TipTap schema；服务端 HTML <-> Yjs 互转
  shared/               领域类型、权限模型、XSS 过滤、SSRF 网段判定（人与 API 共用）
  mcp-server/           只读 MCP Server（stdio），给 CodeBuddy 等 Agent 拉上下文
docker-compose.yml      Postgres + Redis + MinIO + api + web
docs/                   ADR 与 Runbook
```

## 快速开始（本地）

```bash
cp .env.example .env      # 填 JWT_SECRET / DATA_ENCRYPTION_KEY / Gitee OAuth
pnpm install
pnpm --filter @colla/shared build

# 只跑 API（不需要数据库，内存存储，仅开发用）
cd apps/api
NODE_ENV=development COLLA_PERSISTENCE=memory \
JWT_SECRET=dev-secret-dev-secret-dev-secret \
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32) \
pnpm dev
```

默认接口地址 `http://localhost:8080`，Web 端 `pnpm --filter @colla/web dev`（3000）。

需要真实数据库时用 `docker compose up -d postgres redis minio`，把 `.env` 里
`COLLA_PERSISTENCE=postgres`，API 启动时会自动执行 `src/persistence/migrations`。

## 关键设计

**Principal 统一**：人类、Bot、MCP 客户端都是 `Principal`，只有一套 `space_members` 角色表和一套审计。
Bot 令牌以 sha256 存储，明文只在创建时返回一次；撤销即刻失效。

**AI 不直接改正文**：`page_suggestions` 表 + `POST /api/pages/:id/suggestions/:sid/accept`。
Bot 调用 `PATCH /api/pages/:id` 时返回 `202 pending_confirmation`，由人确认后写入并标记 `author_type=bot`。
建议带 `baseVersion`，页面已被改动则 409，避免用旧上下文覆盖新内容。

**版本不可变**：每次写入先插 `page_versions`（含 `author_type`、`change_note`），再更新 `pages.version`。
前端提交 `expectedVersion`，冲突返回 409 而不是静默覆盖。

**权限只有一处**：`packages/shared/src/permissions.ts` 是纯函数，`AccessService` 是唯一入口。
页面级 `restricted` 对空间 editor/viewer 也默认不可见；`page_grants` 只能提权到 editor，不能越过 owner。
不泄露存在性：无权访问统一 404。

**实时协同编辑**：TipTap + Hocuspocus + Yjs，WebSocket 挂在 API 同一端口的 `/collab`。
正文唯一事实来源仍是 `pages.content_html`；`page_collab_states` 只是缓存，任何非协同写入都会清掉它。
连接前先 `POST /api/pages/:id/collab-token` 换取 120 秒、绑定单页的令牌（与会话令牌不通用），权限在连接时与每 15 秒按最新角色重算，撤权即断开。
落盘时服务端把 Yjs 转 HTML 再过一遍 `sanitizeRichText`（客户端内容不可信），每次落盘生成新版本并写审计。
协同文档在线期间，REST 的 PATCH 与采纳建议返回 409；含编辑器不支持格式（如 `details`）的页面拒发令牌，回退普通编辑。
部署注意：只支持单个 API 实例；反向代理必须透传 WebSocket 升级；浏览器连接的地址由 `PUBLIC_API_BASE_URL` 决定。

**仓库地图**：`repos` 表强制 `responsibility` 字段；`GET /api/spaces/:id/repo-map` 输出 Markdown，
MCP 工具 `get_repo_map` 直接返回。批量导入只补骨架，不覆盖人工维护的职责与禁区。

**工作项（Issue / PR 卡片）**：Gitee 已登记仓库的 Issue、PR 与评论经 `POST /api/webhooks/gitee` 落成独立实体
`work_items`（不是 Wiki 页面），读取权限与仓库地图同级（`repo.read`），可在 Web「工作项」页与 MCP
`list_work_items` / `get_work_item` 查看，也可关联到同空间的 Wiki 页面。入口不走登录态，靠签名密钥认证
（`GITEE_WEBHOOK_SECRET`，`token` / `hmac` 两种方式）；去重、乱序保护与审计在同一事务内完成。
Gitee 来源的文本一律按不可信输入处理：Markdown 渲染不解析原始 HTML、剔除 `javascript:` 链接，`html_url` 必须是 Gitee 域的 https 地址。
配置步骤见 `docs/runbook/local-dev.md`。

## 安全基线

| 风险       | 处理                                                                                              |
| ---------- | ------------------------------------------------------------------------------------------------- |
| SQL 注入   | 全部参数化；非法 UUID 在入口被 zod 拦下，不进查询                                                 |
| 越权       | 每个资源接口经 `AccessService`；空间/页面归属逐一校验                                             |
| XSS        | 服务端 `sanitize-html` 白名单；Web 渲染前再过滤一次                                               |
| CSRF       | 会话 Cookie `HttpOnly + SameSite=Lax`；写请求校验 `Origin`                                        |
| SSRF       | `assertPublicHttpUrl` 默认拒绝内网，含 9.\* 10.\* 11.\* 21.\* 30.\* 与回环/链路本地/IPv4 映射地址 |
| 凭据       | Gitee Token 用 AES-256-GCM 加密入库，密钥仅环境变量；Bot 令牌只存摘要                             |
| 重放       | OAuth `state` 双提交校验；限流在登录与回调上；Webhook 用投递 id / 事件摘要去重 + 时间窗           |
| 开放重定向 | 回调只接受站内相对路径                                                                            |

## 常用命令

```bash
pnpm test          # 全部单测与 API 端到端测试（内存存储，无需数据库）
pnpm typecheck     # 类型检查
pnpm build         # 构建 shared → api → mcp → web
pnpm migrate       # 手动跑迁移（API 启动时也会跑）
```

MCP 接入（CodeBuddy 等）：

```json
{
  "mcpServers": {
    "colla": {
      "command": "node",
      "args": ["/opt/Colla/packages/mcp-server/dist/index.js"],
      "env": {
        "COLLA_API_BASE_URL": "http://localhost:8080",
        "COLLA_API_TOKEN": "colla_bot_xxx"
      }
    }
  }
}
```

令牌来自 `POST /api/spaces/:spaceId/bots`（默认 `viewer`，只读）。

# 二期设计：Gitee Webhook + Issue/PR 工作项卡片

- 状态：已实现；事件名与签名算法待真实抓包校准（见下文「待抓包确认」）
- 日期：2026-11-28
- 范围：二期的第一个子项目。IM 通知（ADR-0003）、写回 Gitee、看板不在本期。

## 目标与成功标准

Gitee 上已登记仓库的 Issue / Pull Request / 评论变化，自动沉淀为 Colla 空间里的「工作项」，
人和 Agent（经 MCP）读同一份事实。成功标准：

1. 向 `POST /api/webhooks/gitee` 发送合法事件后，空间内可在 API / Web / MCP 查到对应工作项与评论。
2. 伪造、重放、未登记仓库的请求不产生任何数据，也不泄露登记信息。
3. 工作项的可见性与空间 `repo.read` 权限一致，不存在旁路。

## 已确认的决策

| 项       | 结论                                                       |
| -------- | ---------------------------------------------------------- |
| 卡片形态 | 独立实体 `work_items`，不复用 Wiki 页面                    |
| 验签默认 | `token` 模式；生产建议切 `hmac`                            |
| 正文存储 | 存 Markdown 原文 `body_md`，Web 渲染时转义/过滤，不存 HTML |

## 待抓包确认（尚未完成：当前实现基于下列假设，fixture 均标记 `_unverified`）

以下信息来自第三方开源实现，本轮未能从 Gitee 官方文档核实。实现时采用的假设：
`X-Gitee-Event` 取 `Issue Hook` / `Merge Request Hook` / `Note Hook`；评论用 `noteable_type`（`Issue` / `PullRequest`）指向所属对象；
`hmac` 模式的 `X-Gitee-Token` 为 `base64(HMAC-SHA256(secret, timestamp + "\n" + secret))`；`token` 模式为明文密钥。
校准时可能要改的地方（不止两处）：`parse-gitee.ts` 的 `EVENT_ROUTES`、`NOTEABLE_KINDS` 与各 zod 字段路径；`verify.ts` 的 `computeGiteeSign`、URL 解码与秒/毫秒判定；
`webhooks.controller.ts` 里读取的请求头名（`x-gitee-event` / `x-gitee-token` / `x-gitee-timestamp` / `x-gitee-delivery` 本身也是假设）；
若签名绑定了 body，还要在 `bootstrap.ts` 保留原始字节；最后替换 `test/fixtures/gitee`。

待核实项：

1. `X-Gitee-Event` 头与 payload `hook_name` 的实际取值（Issue / Pull Request / Note 各是什么）。
2. 使用「签名密钥」时 `X-Gitee-Token` 的计算方式（拼接串、编码、是否 URL 编码）。
3. 使用「密码」时 `X-Gitee-Token` 是否为明文密码。
4. 评论事件里如何指向所属 Issue / PR（`noteable_type`、`noteable_id`、`per_iid` 等字段的语义）。

处理方式：在 Gitee 测试仓库配置 Webhook，抓三类真实请求存为 `apps/api/test/fixtures/gitee/*.json`，
解析器与验签以 fixture 为准。抓包结果与本文不一致时，以抓包为准并更新本文。

## 数据模型（迁移 `003_webhook.sql`）

```sql
CREATE TABLE work_items (
  id uuid PRIMARY KEY,
  space_id uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('issue', 'pull_request')),
  external_number text NOT NULL,           -- Gitee 的 Issue 编号 / PR 序号
  title text NOT NULL,
  body_md text NOT NULL DEFAULT '',
  state text NOT NULL,                     -- open | closed | merged（已归一化）
  author_login text,
  html_url text,                           -- 校验失败（非 https / 非 Gitee 域）时为 NULL
  linked_page_id uuid REFERENCES pages (id) ON DELETE SET NULL,
  source_updated_at timestamptz NOT NULL,  -- Gitee 侧更新时间，用于丢弃乱序旧事件
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, kind, external_number)
);
CREATE INDEX work_items_space_idx ON work_items (space_id, updated_at DESC);

CREATE TABLE work_item_comments (
  id uuid PRIMARY KEY,
  work_item_id uuid NOT NULL REFERENCES work_items (id) ON DELETE CASCADE,
  external_id text NOT NULL,
  author_login text,
  body_md text NOT NULL,
  html_url text,
  source_created_at timestamptz NOT NULL,
  UNIQUE (work_item_id, external_id)
);

CREATE TABLE webhook_events (
  id uuid PRIMARY KEY,
  provider text NOT NULL DEFAULT 'gitee',
  event_key text NOT NULL,                 -- 去重键，见下
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_key)
);
```

`linked_page_id` 指向的页面须与工作项同空间；关联时按页面权限校验调用者，且 `restricted` 页面
不会因被关联而暴露给无权者（读取工作项只返回页面 id 与标题，标题仅在调用者能读该页时返回）。

## 配置

新增环境变量（`config.ts` 加载，`.env.example` 已有 `GITEE_WEBHOOK_SECRET`）：

- `GITEE_WEBHOOK_SECRET`：至少 16 字符（`token` 模式下它就是全部认证）；未配置时 Webhook 入口一律返回 503（错误码 `unavailable`），生产环境启动即报错。
- `GITEE_WEBHOOK_SIGN_MODE`：`token`（默认）| `hmac`。
- `GITEE_WEBHOOK_MAX_SKEW_SECONDS`：`hmac` 模式时间窗，默认 300。

## Webhook 入口

`POST /api/webhooks/gitee`，不挂 `AuthGuard`，不走 Origin 检查（服务端到服务端）。

1. 请求体上限 1MB（超限 413）。按 Gitee 的签名算法，签名只绑定 `timestamp` 与密钥、不绑定 body，所以验签不需要原始字节；若抓包显示签名绑定了 body，再补 raw body。
2. 验签（常量时间比较，`crypto.timingSafeEqual`）：
   - `token`：比对 `X-Gitee-Token` 与密钥。
   - `hmac`：按抓包确认的算法校验，并要求 `X-Gitee-Timestamp` 在时间窗内。
3. 验签失败：返回 403，不记录 body、不写审计，仅记录失败原因（不含请求内容）。
4. 限流：只统计验签失败——按来源 IP（`remoteAddress`）使用现有 `RateLimiter`，失败 300 次/分钟后返回 429。验签通过的投递不受限流影响，
   这样反向代理后所有来源共用一个 IP 时，未认证的洪泛也挡不住真实的 Gitee 投递。
5. 验签通过后，处理失败返回 5xx 让 Gitee 重试；业务上"可忽略"的情况一律返回 200。

## 事件处理

1. 由 payload 的仓库全名定位**已登记**的 repo（大小写不敏感，`listByFullName`）。同一 Gitee 仓库可在多个空间登记，
   事件对每个未删除空间各写一份。未登记或空间均已删除 → 返回 200 并忽略，响应体不区分原因，也不记去重。
2. 计算 `event_key` 并插入 `webhook_events`，冲突即重复，返回 200 并跳过。
   `event_key` 取 Gitee 提供的投递 id（若有）；没有则用 `事件类型 + 仓库全名（小写）+ 对象编号 + 动作 + source_updated_at` 的 sha256（必须含仓库名：PR 编号按仓库各自从 1 开始，否则不同仓库的同号事件会被误判重复）。
   所有入库文本剔除 NUL 字符（Postgres 拒绝）；`source_updated_at` / 评论时间必须在 2000 年至「当前时间 + 1 天」之间，否则按载荷异常忽略。
3. Issue / PR 事件 → upsert `work_items`。若入站 `source_updated_at` 早于库内值，丢弃（防乱序覆盖）。
   状态归一化为 `open | closed | merged`，无法识别的状态保留原值并记录警告。
4. 评论事件 → 定位所属工作项；若工作项尚不存在，**丢弃而不是凭空建卡**（避免用评论伪造工作项）。
   此时不记去重，工作项到达后同一条评论重发仍可入库；已入库的评论再次到达不重复入库、不重复审计。
5. 写审计 `webhook.work_item.upsert` / `webhook.comment.add`。审计主体为 `system` 类型的 Principal，
   元数据只含仓库、类型、编号，不含正文。注意：一期只在表约束里允许 `system` 取值，**代码里并未创建过
   系统 Principal**，而 `audit_logs.actor_principal_id` 是 NOT NULL。因此本期迁移 `003` 需插入一个固定 id 的
   `system` Principal（显示名「Gitee Webhook」，无 user、无令牌、不加入任何空间成员），
   内存实现的启动流程做同样的幂等播种。该 Principal 不能登录、不能持有 API 令牌。
6. 全部写入在 `db.tx` 内完成，去重记录与业务写入同事务，避免"记了去重但没落库"。

## 权限与安全

- **已知限制：全实例共用一个 Webhook 密钥。** 任何一个在 Gitee 仓库上配置过该密钥的人，都能伪造指向其他已登记仓库的事件
  （时间戳上限只缓解"冻结"，不能阻止伪造）。需要隔离时，应改为按仓库登记发放独立密钥（加密存储）——后续迭代，未在本期实现。

- 工作项读取：经 `AccessService.requireSpace(principal, spaceId, 'repo.read')`，与仓库地图同级。
- 工作项写入只来自 Webhook 与"关联 Wiki 页"（需空间 `editor` 及以上，且能读目标页）。
- Gitee 来源的正文、标题、评论一律视为不可信文本：存原文，渲染时过滤；不在服务端拼 HTML。
- 工作项的 `html_url` 入库前校验为 `https` 且域名属于配置的 Gitee 域，否则置空，防止伪造链接。
- Webhook 不会自动创建 Colla 用户或成员，`author_login` 只是展示文本。
- 密钥只走环境变量，不进镜像与日志。

## API

均在 `/api/spaces/:spaceId` 下，`AuthGuard` + `AccessService`：

- `GET work-items?kind=&state=&repoId=&limit=&before=`：列表，按 `updated_at` 倒序，游标分页。
- `GET work-items/:id`：详情含评论。
- `PUT work-items/:id/link-page`：关联或取消关联 Wiki 页面（body: `{ pageId: uuid | null }`）。

审计新增 `AuditAction`：`webhook.work_item.upsert`、`webhook.comment.add`、`work_item.link_page`。

## Web

空间页增加「工作项」入口：列表（类型、标题、状态、作者、更新时间、Gitee 链接），详情页展示正文与评论，
并提供关联页面选择。本期不做看板与拖拽。Markdown 渲染必须禁用原始 HTML。

## MCP

新增只读工具 `list_work_items`（`spaceId`、可选 `kind` / `state` / `limit`）与 `get_work_item`，
权限与 REST 一致，复用现有客户端与错误处理。

## 测试

- 验签单元：token 正确/错误/缺失；hmac 正确、篡改 body、时间窗外、重放。
- 解析与归一化单元：以抓包 fixture 驱动，覆盖 Issue、PR（含 merged）、评论。
- e2e（内存存储）：合法事件 → 工作项与评论可查；重复事件幂等；乱序旧事件被丢弃；
  未登记仓库无副作用且响应与已登记一致；评论先于工作项到达被丢弃；
  viewer 可读、非成员 404；关联页面的越权与跨空间被拒；
  伪造/无密钥请求 403 且数据库与审计无新增。
- 迁移：`003_webhook.sql` 在 Postgres 上可重复执行（`IF NOT EXISTS`），内存实现行为一致。

## 本期不做

写回 Gitee、IM 通知、看板、对 Issue/PR 以外事件（push 等）的处理、Webhook 的自动注册
（需用户在 Gitee 手动配置，Runbook 补步骤）。

## 风险

| 风险                  | 缓解                                                       |
| --------------------- | ---------------------------------------------------------- |
| 事件名/签名与假设不符 | 抓包 fixture 先行；验签与解析以 fixture 为准               |
| Gitee 重试导致重复    | `webhook_events` 唯一键 + 同事务                           |
| 乱序事件覆盖新数据    | `source_updated_at` 比较                                   |
| 单实例限制            | 沿用一期结论；多实例时限流与去重表已在库内，限流再换 Redis |

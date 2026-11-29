# Gitee Webhook + 工作项卡片 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gitee 已登记仓库的 Issue / PR / 评论事件，经 `POST /api/webhooks/gitee` 落成空间内的工作项与评论，并可在 API、Web、MCP 中只读查看。

**Architecture:** 新增独立实体 `work_items` / `work_item_comments` / `webhook_events`，沿用一期的 ports（memory + postgres 双实现）、`AccessService` 单点鉴权、`appendAudit` 同事务审计。Webhook 入口不挂 `AuthGuard`，验签 → 解析 → 同事务去重与写入。

**Tech Stack:** NestJS、zod、`pg`、vitest + supertest、Next.js 16、`react-markdown`（仅 Web 渲染）。

**Spec:** `docs/superpowers/specs/2026-11-28-gitee-webhook-work-items-design.md`

## Spec 修订（本计划与 spec 的差异，Task 11 回写到 spec）

1. `work_items.html_url` 改为可空：spec 的 SQL 写 NOT NULL，但安全章节要求"校验失败则置空"，两者矛盾，以后者为准。
2. 不保留请求原始字节：按 Gitee 文档的签名算法，签名只绑定 `timestamp` 与密钥、**不绑定 body**，所以验签用不到 raw body。若 Task 11 的真实抓包显示签名绑定了 body，则回头补 `verify` 并为 json 解析加 `verify` 回调。
3. 同一 Gitee 仓库可在多个空间登记（唯一索引是 `(space_id, lower(gitee_full_name))`），事件对每个已登记空间各写一份，新增 `ReposRepo.listByFullName`。
4. 新增错误码 `unavailable`（HTTP 503），用于未配置 Webhook 密钥。
5. `GITEE_WEBHOOK_SECRET` 至少 16 字符（token 模式下它就是全部认证）。

## Global Constraints

- Webhook 路径 `POST /api/webhooks/gitee`，不挂 `AuthGuard`；请求体上限 1MB（沿用 `json({ limit: '1mb' })`）。
- 验签失败 403，且不写任何数据与审计、日志不含请求内容；未配置密钥 503；限流超限 429；验签通过后"可忽略"的情况一律 200，响应体 `{ ok: true }` 不区分原因。
- 环境变量：`GITEE_WEBHOOK_SECRET`、`GITEE_WEBHOOK_SIGN_MODE`（`token` 默认 | `hmac`）、`GITEE_WEBHOOK_MAX_SKEW_SECONDS`（默认 300）；生产环境缺 `GITEE_WEBHOOK_SECRET` 启动即报错。
- 唯一键：`work_items (repo_id, kind, external_number)`；`work_item_comments (work_item_id, external_id)`；`webhook_events (provider, event_key)`。
- `event_key`：有投递 id 用投递 id；否则 `sha256(事件类型 + 对象编号 + 动作 + source_updated_at)`。
- 入站 `source_updated_at` 早于库内值则丢弃；评论先于工作项到达则丢弃、不建卡。
- 审计动作：`webhook.work_item.upsert`、`webhook.comment.add`、`work_item.link_page`；Webhook 的审计主体是固定 id 的 `system` Principal，元数据不含正文。
- 读取权限 `repo.read`（经 `AccessService.requireSpace`）；关联页面需空间 `page.write` 且目标页 `page.read` 且同空间。
- Gitee 来源文本一律不可信：存原文、不拼 HTML；`html_url` 必须 `https` 且主机属于 Gitee 域，否则存 `null`。
- 工作项列表默认 `limit=30`，上限 100，按 `updated_at` 倒序，`before` 游标。
- 不做：写回 Gitee、IM 通知、看板、push 等其他事件、Webhook 自动注册。

## Review Focus

1. 验签通过但 payload 结构异常（字段缺失、`null`、数字当字符串）→ 200 忽略，不得 5xx（否则 Gitee 无限重试）。→ Task 5、Task 7
2. 同一仓库登记在两个空间 → 各写一份，且只在自己空间可见。→ Task 6、Task 8
3. 软删除空间下的仓库收到事件 → 忽略，不写数据。→ Task 6
4. 超长标题/正文 → 截断而非数据库报错。→ Task 5
5. 评论目标不是 Issue/PR（如 Commit 评论）→ 忽略。→ Task 5

---

## 文件结构

| 文件 | 职责 |
| --- | --- |
| `packages/shared/src/types.ts`、`dto.ts`、`errors.ts` | 工作项类型、系统 Principal id、查询/关联 schema、`unavailable` 错误码 |
| `apps/api/src/persistence/migrations/003_webhook.sql` | 三张表 + 系统 Principal 播种 |
| `apps/api/src/persistence/{ports,memory,postgres}.ts` | 三个新 repo + `ReposRepo.listByFullName` |
| `apps/api/src/config.ts` | `webhook` 配置 |
| `apps/api/src/webhook/verify.ts` | 纯函数验签 |
| `apps/api/src/webhook/parse-gitee.ts` | 纯函数解析/归一化/URL 校验 |
| `apps/api/src/services/webhook.service.ts` | 摄取：定位仓库、去重、upsert、审计（同事务） |
| `apps/api/src/services/work-item.service.ts` | 列表/详情/关联页面 |
| `apps/api/src/http/webhooks.controller.ts`、`work-items.controller.ts` | HTTP 入口 |
| `apps/api/test/fixtures/gitee/*.json`、`test/helpers.ts` | 抓包样本；e2e 公共助手 |
| `packages/mcp-server/src/{client,handlers,index}.ts` | `list_work_items` / `get_work_item` |
| `apps/web/app/spaces/[spaceId]/work-items/**`、`components/markdown.tsx`、`lib/{api,actions}.ts` | 列表、详情、关联页面 |

---

### Task 1: 共享类型、DTO、错误码

**Files:**
- Modify: `packages/shared/src/types.ts`、`packages/shared/src/dto.ts`、`packages/shared/src/errors.ts`
- Test: `packages/shared/test/work-items.test.ts`

**Interfaces:**
- Produces（`types.ts`）：
  - `WORK_ITEM_KINDS = ['issue','pull_request'] as const`、`type WorkItemKind`
  - `SYSTEM_WEBHOOK_PRINCIPAL_ID = '00000000-0000-4000-8000-000000000001'`
  - `interface WorkItem { id; spaceId; repoId; kind: WorkItemKind; externalNumber: string; title: string; bodyMd: string; state: string; authorLogin: string | null; htmlUrl: string | null; linkedPageId: string | null; sourceUpdatedAt: string; createdAt: string; updatedAt: string }`
  - `interface WorkItemComment { id; workItemId; externalId: string; authorLogin: string | null; bodyMd: string; htmlUrl: string | null; sourceCreatedAt: string }`
  - `AuditAction` 追加三个动作（见 Global Constraints）
- Produces（`dto.ts`）：`workItemListQuerySchema`（`kind?`、`state?: trimmed(1,30)`、`repoId?: uuid`、`limit: coerce 1..100 default 30`、`before?: datetime`）、`workItemLinkPageSchema`（`{ pageId: uuid | null }`），及对应 `*Input` 类型
- Produces（`errors.ts`）：`AppErrorCode` 增加 `'unavailable'`（503），静态方法 `AppError.unavailable(message = '服务暂不可用')`

- [ ] **Step 1: 写失败测试** `packages/shared/test/work-items.test.ts`：
  - `列表查询默认 limit=30`：`workItemListQuerySchema.parse({}).limit === 30`
  - `limit=101 被拒绝`、`kind=commit 被拒绝`
  - `关联页面接受 uuid 与 null，拒绝 "x"`
  - `unavailable 错误码映射 503`：`AppError.unavailable().status === 503`
  - `系统 Principal id 是合法 uuid`：`z.string().uuid().safeParse(SYSTEM_WEBHOOK_PRINCIPAL_ID).success`
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/shared exec vitest run test/work-items.test.ts`，预期因导出不存在而 FAIL
- [ ] **Step 3: 实现上述类型、schema 与错误码**（`STATUS` 表补 `unavailable: 503`）
- [ ] **Step 4: 运行确认通过**：同上命令 PASS；再 `pnpm --filter @colla/shared build && pnpm typecheck`（`Record<AppErrorCode, …>` 若在别处被穷举会在此暴露，一并补齐）
- [ ] **Step 5: Commit** `feat(shared): 工作项类型、DTO 与 unavailable 错误码`

---

### Task 2: 迁移与持久化（ports / memory / postgres）

**Files:**
- Create: `apps/api/src/persistence/migrations/003_webhook.sql`
- Modify: `apps/api/src/persistence/ports.ts`、`memory.ts`、`postgres.ts`
- Test: `apps/api/test/work-items.repo.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `WorkItem`、`WorkItemComment`、`SYSTEM_WEBHOOK_PRINCIPAL_ID`
- Produces（`ports.ts`，并加入 `RepoPorts` 的 `workItems` / `workItemComments` / `webhookEvents` 三个字段）：

```ts
export interface WorkItemUpsertInput {
  id: string; spaceId: string; repoId: string; kind: WorkItemKind; externalNumber: string;
  title: string; bodyMd: string; state: string; authorLogin: string | null;
  htmlUrl: string | null; sourceUpdatedAt: string; now: string;
}
export interface WorkItemsRepo {
  /** 键为 (repoId, kind, externalNumber)；入站 sourceUpdatedAt 严格早于库内值时不覆盖，applied=false */
  upsertFromSource(input: WorkItemUpsertInput): Promise<{ item: WorkItem; applied: boolean }>;
  findById(id: string): Promise<WorkItem | null>;
  findByKey(repoId: string, kind: WorkItemKind, externalNumber: string): Promise<WorkItem | null>;
  list(spaceId: string, opts: { kind?: WorkItemKind; state?: string; repoId?: string; limit: number; before?: string }): Promise<WorkItem[]>;
  setLinkedPage(id: string, pageId: string | null, at: string): Promise<WorkItem>;
}
export interface WorkItemCommentsRepo {
  addIfAbsent(input: Omit<WorkItemComment, 'id'> & { id: string }): Promise<{ comment: WorkItemComment; created: boolean }>;
  listByItem(workItemId: string, limit: number): Promise<WorkItemComment[]>; // 按 sourceCreatedAt 升序
}
export interface WebhookEventsRepo {
  /** true = 首次出现；false = 重复 */
  recordIfNew(input: { id: string; provider: 'gitee'; eventKey: string; eventType: string; at: string }): Promise<boolean>;
}
// ReposRepo 追加：
listByFullName(giteeFullName: string): Promise<RepoRegistration[]>; // 大小写不敏感，跨空间
```

- [ ] **Step 1: 写失败测试** `work-items.repo.test.ts`，用 `describe.each` 对 `createMemoryDb()` 跑；设置了 `TEST_DATABASE_URL` 时再加一组 `createPostgresDb`（先 `DROP SCHEMA` + `migrate`，抄 `api.e2e.test.ts:15-23`）。用例：
  - `系统 Principal 已播种且类型为 system`：`principals.findById(SYSTEM_WEBHOOK_PRINCIPAL_ID)` 的 `type === 'system'`
  - `首次 upsert applied=true`
  - `乱序旧事件 applied=false 且标题不被覆盖`
  - `相同 sourceUpdatedAt 重复 upsert 幂等（applied=true，仍只有一条）`
  - `同仓库同编号不同 kind 是两条`
  - `list 按 updatedAt 倒序，kind/state/repoId 过滤与 before 游标生效`
  - `addIfAbsent 同 externalId 第二次 created=false`
  - `recordIfNew 第二次返回 false`
  - `listByFullName 大小写不敏感并跨空间返回`
  - `删除仓库级联删除其工作项`
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/work-items.repo.test.ts`
- [ ] **Step 3: 写 `003_webhook.sql`**：按 spec 建三张表与索引（全部 `IF NOT EXISTS`，`html_url` 可空），末尾 `INSERT INTO principals (id, type, display_name, user_id, is_platform_admin) VALUES ('00000000-0000-4000-8000-000000000001','system','Gitee Webhook',NULL,false) ON CONFLICT (id) DO NOTHING;`
- [ ] **Step 4: 实现 postgres 版**：`upsertFromSource` 用 `INSERT … ON CONFLICT (repo_id, kind, external_number) DO UPDATE … WHERE work_items.source_updated_at <= EXCLUDED.source_updated_at RETURNING *`，无返回行时再 `findByKey` 并 `applied=false`；`recordIfNew` 用 `ON CONFLICT DO NOTHING RETURNING id`。
- [ ] **Step 5: 实现 memory 版**：与 postgres 语义一致；`createMemoryDb` 构造时往 `principals` 播种系统 Principal；`reposRepo.remove` 同步删除该仓库的工作项及其评论。
- [ ] **Step 6: 运行确认通过**：同 Step 2 命令 PASS；`pnpm --filter @colla/api typecheck`
- [ ] **Step 7: Commit** `feat(api): 工作项持久化与 003 迁移`

---

### Task 3: Webhook 配置

**Files:**
- Modify: `apps/api/src/config.ts`、`.env.example`
- Test: `apps/api/test/config.test.ts`

**Interfaces:**
- Produces: `AppConfig.webhook: { secret: string; signMode: 'token' | 'hmac'; maxSkewSeconds: number } | null`

- [ ] **Step 1: 写失败测试**（沿用 `api.e2e.test.ts` 的 `baseEnv` 取值）：
  - `未配置密钥时 webhook 为 null`
  - `配置后默认 signMode=token、maxSkewSeconds=300`
  - `GITEE_WEBHOOK_SIGN_MODE=hmac 生效`；`=foo 抛错`
  - `密钥短于 16 字符抛错`
  - `production 缺 GITEE_WEBHOOK_SECRET 抛错`（同时给足 production 其他必填项：postgres、`GITEE_CLIENT_ID/SECRET`）
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/config.test.ts`
- [ ] **Step 3: 在 `envSchema` 增加三个变量并组装 `webhook`**；production 校验追加在现有两条之后；`.env.example` 补 `GITEE_WEBHOOK_SIGN_MODE=token`、`GITEE_WEBHOOK_MAX_SKEW_SECONDS=300` 与注释。
- [ ] **Step 4: 运行确认通过**：同 Step 2 命令 PASS
- [ ] **Step 5: Commit** `feat(api): Webhook 密钥与验签模式配置`

---

### Task 4: 验签（纯函数）

**Files:**
- Create: `apps/api/src/webhook/verify.ts`
- Test: `apps/api/test/webhook-verify.test.ts`

**Interfaces:**
- Produces:

```ts
export type VerifyFailure = 'missing_token' | 'bad_token' | 'missing_timestamp' | 'stale_timestamp' | 'bad_signature';
export interface VerifyInput {
  mode: 'token' | 'hmac'; secret: string; maxSkewSeconds: number; nowMs: number;
  token: string | undefined;      // X-Gitee-Token
  timestamp: string | undefined;  // X-Gitee-Timestamp（毫秒；小于 1e12 视为秒）
}
export function verifyGiteeWebhook(input: VerifyInput): { ok: true } | { ok: false; reason: VerifyFailure };
export function computeGiteeSign(secret: string, timestamp: string): string;
```

`computeGiteeSign` = `base64(HMAC-SHA256(key=secret, msg=`${timestamp}\n${secret}`))`。这是按 Gitee 文档的记忆实现，**属待验证假设**，由 Task 11 的真实抓包确认；比较前对入站 token 先做一次 `decodeURIComponent`（Gitee 文档里签名是 URL 编码的）。

- [ ] **Step 1: 写失败测试**：
  - token 模式：`正确 token 通过`、`错误 token → bad_token`、`缺失 → missing_token`、`长度不同的 token 也不抛异常，返回 bad_token`
  - hmac 模式：`用 computeGiteeSign 生成的签名通过`、`URL 编码后的签名通过`、`密钥不同 → bad_signature`、`缺 timestamp → missing_timestamp`、`超出 ±300 秒 → stale_timestamp`（过去与未来各一例）、`秒级时间戳（10 位）同样按时间窗判断`、`timestamp 非数字 → stale_timestamp`
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/webhook-verify.test.ts`
- [ ] **Step 3: 实现**：比较一律 `timingSafeEqual(sha256(a), sha256(b))`（先摘要再比，消除长度泄露与长度不等的异常）。
- [ ] **Step 4: 运行确认通过**：同 Step 2 命令 PASS
- [ ] **Step 5: Commit** `feat(api): Gitee Webhook 验签（token / hmac）`

---

### Task 5: 载荷解析与归一化（纯函数 + fixtures）

**Files:**
- Create: `apps/api/src/webhook/parse-gitee.ts`、`apps/api/test/fixtures/gitee/{issue-open,pr-open,pr-merged,note-on-issue,note-on-pr,note-on-commit}.json`
- Test: `apps/api/test/webhook-parse.test.ts`

**Interfaces:**
- Produces:

```ts
export type ParsedWebhook =
  | { type: 'work_item'; repoFullName: string; kind: WorkItemKind; externalNumber: string; title: string; bodyMd: string;
      state: string; authorLogin: string | null; htmlUrl: string | null; sourceUpdatedAt: string; action: string; eventKey: string }
  | { type: 'comment'; repoFullName: string; kind: WorkItemKind; externalNumber: string; externalId: string;
      authorLogin: string | null; bodyMd: string; htmlUrl: string | null; sourceCreatedAt: string; eventKey: string }
  | { type: 'ignored'; reason: 'unknown_event' | 'malformed' | 'unsupported_target' };
export function parseGiteeWebhook(input: { event: string | undefined; deliveryId: string | undefined; payload: unknown; allowedUrlHosts: string[] }): ParsedWebhook;
export function safeGiteeUrl(url: unknown, allowedHosts: string[]): string | null;
```

事件路由用**一张表**：键为 `X-Gitee-Event` 的值，假设为 `'Issue Hook'`、`'Merge Request Hook'`、`'Note Hook'`。字段来源（假设，以 fixture 为准）：仓库全名取 `repository.full_name`（缺则 `repository.path_with_namespace`）；Issue 取 `issue.{number,title,body,state,updated_at,html_url,user.login}`；PR 取 `pull_request.{number,title,body,state,merged,updated_at,html_url,user.login}`，`action` 取顶层 `action`；评论取 `noteable_type`（`Issue`/`PullRequest` 之外一律 `unsupported_target`）、`comment.{id,body,html_url,user.login,created_at}` 以及对应的 `issue` 或 `pull_request` 的 `number`。常量：标题最长 500 字符、正文最长 100000 字符（截断）。状态归一：PR `merged===true` 或 `state==='merged'` → `merged`；`open`/`closed` 原样；其余保留原值（`console.warn` 仅输出状态值，不输出正文）。`eventKey` 规则见 Global Constraints。

- [ ] **Step 1: 创建 fixtures**：依据上述假设字段手写，每个文件顶层带 `"_unverified": true`（Task 11 用真实抓包替换并删掉该标记）。`note-on-commit.json` 的 `noteable_type` 为 `Commit`。
- [ ] **Step 2: 写失败测试**：
  - `Issue 事件解析出 kind=issue、number 为字符串、state=open`
  - `PR merged 事件归一化为 merged`
  - `评论解析出所属 kind 与 number`
  - `Commit 评论 → ignored/unsupported_target`
  - `未知事件头 → ignored/unknown_event`
  - `payload 为 null、数组、缺 repository、number 为 null → ignored/malformed 且不抛异常`
  - `标题 600 字符被截断到 500；正文 150000 字符被截断到 100000`
  - `有 deliveryId 时 eventKey 等于 deliveryId；无则为 64 位十六进制，且同输入稳定、改 updated_at 后变化`
  - `safeGiteeUrl：https://gitee.com/a/b 通过；javascript:、http://、https://evil.example、非字符串均返回 null；子域名 evil.gitee.com.evil.example 返回 null`
- [ ] **Step 3: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/webhook-parse.test.ts`
- [ ] **Step 4: 实现**：用 zod `safeParse` 做宽松结构校验（未知字段忽略），任何校验失败返回 `ignored/malformed`，函数整体不抛异常。
- [ ] **Step 5: 运行确认通过**：同 Step 3 命令 PASS
- [ ] **Step 6: Commit** `feat(api): Gitee 载荷解析、归一化与 URL 校验`

---

### Task 6: 摄取服务

**Files:**
- Create: `apps/api/src/services/webhook.service.ts`
- Modify: `apps/api/src/container.ts`
- Test: `apps/api/test/webhook-ingest.test.ts`

**Interfaces:**
- Consumes: Task 2 的 ports、Task 5 的 `parseGiteeWebhook`、`appendAudit`、`SYSTEM_WEBHOOK_PRINCIPAL_ID`
- Produces:

```ts
export type IngestResult = 'accepted' | 'ignored' | 'duplicate';
export class WebhookService {
  constructor(db: Db, allowedUrlHosts: string[]);
  ingest(input: { event: string | undefined; deliveryId: string | undefined; payload: unknown }): Promise<IngestResult>;
}
// Container 增加字段：webhooks: WebhookService
```

`allowedUrlHosts` 在容器里取 `['gitee.com', new URL(config.gitee.oauthBase).hostname]`（无 gitee 配置时只有 `gitee.com`），去重。系统 Principal 通过 `db.ports.principals.findById(SYSTEM_WEBHOOK_PRINCIPAL_ID)` 取得，找不到则抛错（迁移/播种缺失属部署错误，应响应 5xx）。

处理顺序：解析 → `ignored` 直接返回 → `listByFullName` → 过滤掉空间已软删除的仓库 → 无可写仓库返回 `ignored` → `db.tx` 内 `recordIfNew`，为 false 返回 `duplicate` → 对每个仓库：`work_item` 走 `upsertFromSource`（`applied=false` 不写审计）；`comment` 走 `findByKey`，不存在则跳过，存在则 `addIfAbsent`（`created=true` 才写审计）→ 全部在同一事务。工作项审计 `targetType='work_item'`，元数据仅 `{ repo: fullName, kind, number, action }`。

- [ ] **Step 1: 写失败测试**（`createMemoryDb()` + 手动建空间/仓库，抄 `work-items.repo.test.ts` 的造数方式）：
  - `Issue 事件写入工作项并产生一条 webhook.work_item.upsert 审计，审计主体为系统 Principal，元数据不含正文`
  - `同一事件投递两次：第二次返回 duplicate，工作项与审计数量不变`
  - `乱序旧事件：工作项不被覆盖，也不新增审计`
  - `未登记仓库返回 ignored，且 webhook_events 无新增`
  - `评论先于工作项到达：ignored 语义（无工作项、无评论、无审计），之后工作项到达再重发该评论可入库`
  - `评论入库后再次投递（不同 deliveryId）：不重复入库、不重复审计`
  - `同一仓库登记在两个空间：两个空间各有一份工作项`
  - `仓库所在空间已软删除：ignored，无写入`
  - `htmlUrl 为 javascript: 时存为 null`
  - `事务回滚（仅 Postgres 组，需 TEST_DATABASE_URL）：让 audit.append 抛错，webhook_events 与工作项都不残留`（内存实现的 `tx` 直接透传、不会回滚，该用例在内存组跳过并在用例名里注明）
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/webhook-ingest.test.ts`
- [ ] **Step 3: 实现 `WebhookService` 并接入 `createContainer`**
- [ ] **Step 4: 运行确认通过**：同 Step 2 命令 PASS；`pnpm --filter @colla/api typecheck`
- [ ] **Step 5: Commit** `feat(api): Webhook 摄取服务（去重、乱序保护、审计）`

---

### Task 7: Webhook HTTP 入口

**Files:**
- Create: `apps/api/src/http/webhooks.controller.ts`、`apps/api/test/helpers.ts`
- Modify: `apps/api/src/app.module.ts`、`apps/api/src/http/error.filter.ts`（仅当下面的 413 用例需要）
- Test: `apps/api/test/webhook.e2e.test.ts`

**Interfaces:**
- Consumes: Task 3 的 `config.webhook`、Task 4 的 `verifyGiteeWebhook`、Task 6 的 `container.webhooks.ingest`、`RateLimiter`
- Produces: `POST /api/webhooks/gitee` → `200 { ok: true }`；`helpers.ts` 导出 `baseEnv(extra?)`、`startApp(extraEnv?) → { app, container, http }`、`login(http, name) → cookie`（抄 `api.e2e.test.ts:15-62`，仅供新测试文件使用，不改动旧测试）

控制器：`@Controller('api/webhooks')`、`@Post('gitee') @HttpCode(200)`、不使用 `AuthGuard`。流程：`config.webhook` 为空 → `AppError.unavailable()`；按 `req.socket.remoteAddress` 限流 300 次/分钟，超限 `AppError.rateLimited()`；验签失败 → `AppError.forbidden('签名无效')` 并仅 `console.warn('[webhook] rejected', reason)`；通过后调用 `ingest`，返回 `{ ok: true }`。事件头取 `x-gitee-event`，投递 id 取 `x-gitee-delivery`（无则 `undefined`）。

- [ ] **Step 1: 写失败测试** `webhook.e2e.test.ts`（token 模式；每个用例先建空间并登记 `acme/app`；请求头 `x-gitee-event`、`x-gitee-token` 用 fixtures）：
  - `合法 Issue 事件 → 200，工作项可在 GET /api/spaces/:id/work-items 查到`（该断言依赖 Task 8，此步先断言审计 `GET /api/spaces/:id/audit` 出现 `webhook.work_item.upsert`；Task 8 完成后补上工作项断言）
  - `错误 token → 403，审计与工作项均无新增`
  - `缺 token → 403`
  - `未配置密钥 → 503`（用不带 secret 的 env 另起一个 app）
  - `未登记仓库与已登记仓库返回体完全一致（均为 {"ok":true}）`
  - `签名通过但载荷结构异常 → 200 且无写入`
  - `超过 1MB 的请求体 → 413，无写入`（若 `AppErrorFilter` 把 body-parser 错误映射成 500，则让它透传 `status < 500` 的 http-errors）
  - `超出限流 → 429`（连续发 301 个错误 token 请求）
  - `hmac 模式：用 computeGiteeSign 生成签名的请求 → 200；过期时间戳 → 403`
  - `不带 Cookie 与 Origin 头即可通过验签（服务端对服务端）；带跨站 Origin 头的请求被现有 originCheck 拒绝为 403`（Gitee 不发 Origin，这是预期行为，只断言并记录，不改 `originCheck`）
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/webhook.e2e.test.ts`
- [ ] **Step 3: 实现控制器并在 `AppModule` 注册**
- [ ] **Step 4: 运行确认通过**：同 Step 2 命令 PASS；再跑全量 `pnpm --filter @colla/api test` 确认旧用例不受影响
- [ ] **Step 5: Commit** `feat(api): POST /api/webhooks/gitee`

---

### Task 8: 工作项查询与页面关联（API）

**Files:**
- Create: `apps/api/src/services/work-item.service.ts`、`apps/api/src/http/work-items.controller.ts`
- Modify: `apps/api/src/container.ts`、`apps/api/src/app.module.ts`、`apps/api/test/webhook.e2e.test.ts`（补 Task 7 留的断言）
- Test: `apps/api/test/work-items.e2e.test.ts`

**Interfaces:**
- Consumes: Task 2 的 repos、`AccessService`、`appendAudit`、Task 1 的 schema
- Produces:

```ts
export interface WorkItemView extends WorkItem {
  repoFullName: string;
  linkedPage: { id: string; title: string | null } | null; // title 仅在调用者能读该页时给出
}
export class WorkItemService {
  constructor(db: Db, access: AccessService);
  list(principal: Principal, spaceId: string, query: WorkItemListInput): Promise<WorkItemView[]>;
  get(principal: Principal, spaceId: string, itemId: string): Promise<WorkItemView & { comments: WorkItemComment[] }>;
  linkPage(principal: Principal, spaceId: string, itemId: string, pageId: string | null, meta: RequestMeta): Promise<WorkItemView>;
}
// Container 增加字段：workItems: WorkItemService
```

路由（`@Controller('api/spaces/:spaceId/work-items')` + `AuthGuard`）：`GET /`、`GET /:itemId`、`PUT /:itemId/link-page`。`list` 与 `get` 用 `requireSpace(…, 'repo.read')`；`get` 与 `linkPage` 须校验工作项属于该 `spaceId`，否则 404；`linkPage` 用 `requireSpace(…, 'page.write')`，再 `requirePage(…, 'page.read')`，页面不在该空间则 404；`pageId=null` 取消关联；写 `work_item.link_page` 审计（元数据 `{ pageId }`）。`before` 游标取上一页最后一条的 `updatedAt`。

- [ ] **Step 1: 写失败测试**（先通过 Task 7 的 webhook 造数，再查接口）：
  - `viewer 可列出并读取详情（含评论，按时间升序）`
  - `非成员访问 → 404；别的空间的 itemId → 404`
  - `kind/state/repoId 过滤、limit 与 before 游标分页`
  - `同一仓库登记在两个空间，用户只属于其中一个：只看到自己空间那一份`
  - `editor 关联同空间页面成功，响应含页面标题与 work_item.link_page 审计`
  - `viewer 关联 → 403`
  - `关联其他空间的页面 → 404`
  - `关联调用者无权读取的 restricted 页面 → 404`
  - `另一位只读成员读到 linkedPage.title 为 null（无权读该受限页）而 id 仍在`
  - `pageId=null 取消关联`
  - `Bot 令牌（viewer）可读列表`
  - 回到 `webhook.e2e.test.ts`：补上"合法事件后工作项可经 API 查到"的断言
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/api exec vitest run test/work-items.e2e.test.ts`
- [ ] **Step 3: 实现服务、控制器与容器接线**
- [ ] **Step 4: 运行确认通过**：`pnpm --filter @colla/api test`
- [ ] **Step 5: Commit** `feat(api): 工作项列表、详情与关联 Wiki 页面`

---

### Task 9: MCP 只读工具

**Files:**
- Modify: `packages/mcp-server/src/client.ts`、`handlers.ts`、`index.ts`、`test/mcp.test.ts`

**Interfaces:**
- Consumes: Task 8 的两个 GET 接口
- Produces:

```ts
// client.ts
export interface CollaWorkItem { id: string; kind: string; externalNumber: string; title: string; state: string;
  authorLogin: string | null; htmlUrl: string | null; repoFullName: string; updatedAt: string; bodyMd?: string;
  comments?: Array<{ authorLogin: string | null; bodyMd: string; sourceCreatedAt: string }> }
listWorkItems(spaceId: string, opts?: { kind?: string; state?: string; limit?: number }): Promise<CollaWorkItem[]>;
getWorkItem(spaceId: string, itemId: string): Promise<CollaWorkItem>;
// handlers.ts：list_work_items(input: { spaceId; kind?; state?; limit? }): Promise<ToolText>；get_work_item(input: { spaceId; itemId }): Promise<ToolText>
```

- [ ] **Step 1: 写失败测试**（沿用 `fakeClient` 写法）：
  - `list_work_items 输出每条含 kind、编号、标题、状态、仓库与链接`
  - `空结果返回"没有匹配的工作项。"`
  - `get_work_item 输出正文与评论`
  - `客户端抛错时返回 isError`
  - `客户端把 kind/state/limit 编码进查询串，spaceId 不做拼接以外的处理`（用注入的 `fetchImpl` 断言请求 URL）
- [ ] **Step 2: 运行确认失败**：`pnpm --filter @colla/mcp-server exec vitest run`
- [ ] **Step 3: 实现 client / handlers，并在 `index.ts` 用 `registerTool` 注册两个工具**（`spaceId`、`itemId` 为 `z.string().uuid()`，`limit` 为 `z.number().int().min(1).max(100).optional()`）；启动日志的工具清单同步更新。
- [ ] **Step 4: 运行确认通过**：同 Step 2 命令 PASS；`pnpm --filter @colla/mcp-server typecheck`
- [ ] **Step 5: Commit** `feat(mcp): list_work_items 与 get_work_item`

---

### Task 10: Web 工作项页面

**Files:**
- Create: `apps/web/app/spaces/[spaceId]/work-items/page.tsx`、`apps/web/app/spaces/[spaceId]/work-items/[itemId]/page.tsx`、`apps/web/components/markdown.tsx`
- Modify: `apps/web/lib/api.ts`、`apps/web/lib/actions.ts`、`apps/web/app/spaces/[spaceId]/page.tsx`、`apps/web/package.json`

**Interfaces:**
- Consumes: Task 8 的接口
- Produces: `lib/api.ts` 导出 `WorkItem`（同 `WorkItemView`）、`listWorkItems(spaceId, query?)`、`getWorkItem(spaceId, itemId)`；`apiSend` 的 `method` 联合类型加入 `'PUT'`；`lib/actions.ts` 导出 `linkWorkItemPageAction(spaceId: string, itemId: string, formData: FormData): Promise<void>`（`pageId` 为空串时发 `null`）；`<Markdown source={string} />`

- [ ] **Step 1: 安装依赖**：`pnpm --filter @colla/web add react-markdown`。**不要**加 `rehype-raw`，保持原始 HTML 不被渲染；`Markdown` 组件不传自定义 `urlTransform`（沿用默认，会剔除 `javascript:` 链接）。若安装因网络失败，改为把正文放进 `<pre style={{ whiteSpace: 'pre-wrap' }}>` 作为兜底，并在最终说明里写明。
- [ ] **Step 2: 实现 `lib/api.ts` 与 `actions.ts` 的新增项**
- [ ] **Step 3: 列表页**：表头为类型、标题（链接到详情）、状态、仓库、作者、更新时间、Gitee 链接（`target="_blank" rel="noreferrer noopener"`，仅当 `htmlUrl` 非空）；顶部有 `kind` 与 `state` 筛选（GET 表单）；空态文案"还没有工作项。在 Gitee 仓库里配置 Webhook 后，Issue 与 PR 会出现在这里。"；空间页仓库区上方加入口链接"工作项 →"。
- [ ] **Step 4: 详情页**：标题、状态徽标、仓库、作者、`<Markdown>` 正文、评论列表（每条 `<Markdown>`）、"关联 Wiki 页面"表单（下拉取 `listPages`，含"不关联"选项；仅当 `space.role` 为 `owner|admin|editor` 时显示；`linkedPage.title` 为 `null` 时显示"（无权查看的页面）"）。
- [ ] **Step 5: 验证**：`pnpm --filter @colla/web typecheck` 与 `pnpm --filter @colla/web build` 均通过；新页面出现在构建输出的路由表中。
- [ ] **Step 6: 手工冒烟**（`COLLA_PERSISTENCE=memory` 起 API 与 Web，`dev-login` 后建空间、登记仓库、用 curl 发一个 fixture 事件）：列表页出现该工作项；详情页正文里放 `<script>alert(1)</script>` 与 `[x](javascript:alert(1))` 的评论，页面上脚本不执行、链接不可点击。把结果写进最终汇报。
- [ ] **Step 7: Commit** `feat(web): 工作项列表、详情与页面关联`

---

### Task 11: 真实抓包校准、文档与总验证

**Files:**
- Modify: `apps/api/test/fixtures/gitee/*.json`、`apps/api/src/webhook/{verify,parse-gitee}.ts`（仅在抓包与假设不符时）、`docs/superpowers/specs/2026-11-28-gitee-webhook-work-items-design.md`、`docs/runbook/local-dev.md`、`README.md`、`.env.example`

- [ ] **Step 1: 取得真实请求**：向用户索取在 Gitee 测试仓库配置 Webhook 后抓到的 Issue、PR（含合并）、Issue 评论、PR 评论的请求（请求头与 body，**先把密钥、token、邮箱脱敏**）。**没有真实样本则本任务的 Step 2–3 不得标记完成**，其余步骤照常做，并在最终汇报中明确"事件名与签名算法仍是未验证假设"。
- [ ] **Step 2: 用真实样本替换 fixtures 并删除 `_unverified`**；`pnpm --filter @colla/api exec vitest run test/webhook-parse.test.ts test/webhook-verify.test.ts` 若失败，按样本修正路由表、字段路径与 `computeGiteeSign`，再次运行直到 PASS。如样本显示签名绑定 body，按"Spec 修订 #2"补 raw body。
- [ ] **Step 3: 回写 spec**：落实"Spec 修订"五条，把"待抓包确认"一节改为"已确认的 Gitee 行为"并写入实际事件名与签名算法。
- [ ] **Step 4: Runbook 与 README**：`local-dev.md` 新增"配置 Gitee Webhook"一节（URL `PUBLIC_API_BASE_URL/api/webhooks/gitee`、签名密钥与 `GITEE_WEBHOOK_SECRET` 一致、勾选 Issue / Pull Request / 评论事件、必须 HTTPS、生产用 hmac）与常见故障（403、503、429、事件未登记被忽略）；更新测试数量说明；`README.md` 在一期/二期列表与目录说明里加入工作项；`.env.example` 注释补全。
- [ ] **Step 5: 总验证**：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build` 全部通过；`git status` 干净。
- [ ] **Step 6: Commit** `docs: Gitee Webhook 抓包校准与运维说明`

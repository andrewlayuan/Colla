# Runbook：本地开发与首次部署

## 1. 本地（无需数据库）

```bash
pnpm install
pnpm --filter @colla/shared build

cd apps/api
NODE_ENV=development \
COLLA_PERSISTENCE=memory \
JWT_SECRET=dev-secret-dev-secret-dev-secret \
DATA_ENCRYPTION_KEY=$(openssl rand -base64 32) \
pnpm dev
```

- API：`http://localhost:8080/health`
- Web：另开一个终端 `pnpm --filter @colla/web dev` → `http://localhost:3000`
- 开发登录（非生产）：`POST /auth/dev-login {"login":"alice"}`，或 Web 登录页的表单

验证点：

```bash
pnpm test        # shared 87 + editor 11 + api 160（另 1 个仅 Postgres 的用例跳过）+ mcp 14
pnpm typecheck
pnpm build
```

## 2. 带数据库

```bash
cp .env.example .env
# 必须替换：JWT_SECRET、DATA_ENCRYPTION_KEY、POSTGRES_PASSWORD、REDIS_PASSWORD、MINIO_ROOT_PASSWORD

docker compose up -d postgres redis minio
# .env 里 COLLA_PERSISTENCE=postgres
pnpm --filter @colla/shared build && pnpm --filter @colla/api dev
```

API 启动会自动执行 `apps/api/src/persistence/migrations/*.sql`，已执行过的记录在 `schema_migrations`。

## 3. 首次部署

1. 在 Gitee 创建 OAuth 应用，回调填 `PUBLIC_API_BASE_URL/auth/gitee/callback`
2. `.env` 填 `GITEE_CLIENT_ID` / `GITEE_CLIENT_SECRET`，`BOOTSTRAP_ADMIN_LOGINS` 填首位管理员的 Gitee login
3. `docker compose up -d --build`
4. 首个管理员用 Gitee 登录 → 建「研发」空间（模板 Agent 手册）→ 注册仓库
5. 在空间里建 Bot（默认 viewer），把令牌配进 MCP 客户端

## 4. 配置 Gitee Webhook（工作项）

在 Gitee 仓库「管理 → WebHooks」添加：

1. URL：`PUBLIC_API_BASE_URL/api/webhooks/gitee`（生产必须 HTTPS；Gitee 需要能访问到该地址）
2. 签名密钥 / 密码：填与 `.env` 里 `GITEE_WEBHOOK_SECRET` 相同的值（至少 16 字符，`openssl rand -base64 24` 生成）
3. 勾选事件：Issues、Pull Request、评论（Comment）；其他事件会被忽略
4. 校验方式：本地默认 `GITEE_WEBHOOK_SIGN_MODE=token`（Gitee 里选「密码」）；生产推荐 `hmac`（Gitee 里选「签名密钥」）
5. 该仓库必须已在某个空间里登记（空间 → 仓库），否则事件会被静默忽略
6. 在 Gitee 点「测试」或新建一个 Issue，随后在空间页的「工作项」里查看

> 当前实现的事件名（`Issue Hook` / `Merge Request Hook` / `Note Hook`）与 `hmac` 签名公式尚未用真实抓包验证
> （见 spec「待抓包确认」）。首次对接请先在测试仓库抓一份真实请求核对；不符时需要核对
> `parse-gitee.ts`（`EVENT_ROUTES`、`NOTEABLE_KINDS`、字段路径）、`verify.ts`（`computeGiteeSign`）、`webhooks.controller.ts`（请求头名），并替换 `apps/api/test/fixtures/gitee`。
> 全实例共用一个 `GITEE_WEBHOOK_SECRET`：知道该密钥的人可以伪造指向任意已登记仓库的事件，请只把它交给可信的仓库管理员。

## 5. 常见故障

| 现象                          | 排查                                                                                                                                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 启动报「环境变量不合法」      | 缺少 `JWT_SECRET` / `DATA_ENCRYPTION_KEY`（必须是 base64 的 32 字节）                                                                                                                                                                                      |
| 登录 502                      | 未配置 Gitee OAuth，或回调地址与 Gitee 应用不一致                                                                                                                                                                                                          |
| 登录后仍 401                  | Cookie 域/`COOKIE_SECURE` 与访问协议不匹配；HTTPS 场景必须 `COOKIE_SECURE=true`                                                                                                                                                                            |
| 写接口 403 且带 Origin 提示   | 前端域名不在允许列表；检查 `PUBLIC_WEB_BASE_URL`                                                                                                                                                                                                           |
| Bot 调用返回 202              | 正常：AI 写入转建议，需要人在页面上确认                                                                                                                                                                                                                    |
| 迁移失败                      | 手工执行对应 SQL 并检查 `schema_migrations`，不要直接改已应用的迁移文件                                                                                                                                                                                    |
| Webhook 返回 403              | 密钥与 `GITEE_WEBHOOK_SECRET` 不一致，或校验方式（token/hmac）与 `GITEE_WEBHOOK_SIGN_MODE` 不一致；`hmac` 还要检查服务器时钟（时间窗默认 300 秒）。服务端日志有 `[webhook] rejected <原因>`                                                                |
| Webhook 返回 503              | 未配置 `GITEE_WEBHOOK_SECRET`                                                                                                                                                                                                                              |
| Webhook 返回 429              | 同一来源 IP 的**验签失败**超过 300 次/分钟（验签通过的请求不受限流）；多半是密钥配置错误后 Gitee 反复重试，先按 403 排查                                                                                                                                   |
| Webhook 返回 200 但没有工作项 | 正常的「静默忽略」：仓库未在任何空间登记、空间已删除、事件类型不支持、评论先于其工作项到达（工作项出现后重发即可）。服务端日志有 `[webhook] ignored reason=<unknown_event / malformed / unsupported_target / no_registered_repo> event=<事件名>`，据此区分 |

## 6. 回滚

- 应用：`git revert` + 重新 `docker compose up -d --build`
- 数据库：迁移只前滚。回滚先备份（`pg_dump`），再按版本单独写反向 SQL，禁止删表了事
- Bot 令牌泄露：`POST /api/spaces/:id/bots/:botId/revoke` 立即失效，审计里可查该 Bot 的全部写入建议

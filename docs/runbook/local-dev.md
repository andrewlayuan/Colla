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
pnpm test        # shared 81 + editor 11 + api 52 + mcp 9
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

## 4. 常见故障

| 现象                        | 排查                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- |
| 启动报「环境变量不合法」    | 缺少 `JWT_SECRET` / `DATA_ENCRYPTION_KEY`（必须是 base64 的 32 字节）           |
| 登录 502                    | 未配置 Gitee OAuth，或回调地址与 Gitee 应用不一致                               |
| 登录后仍 401                | Cookie 域/`COOKIE_SECURE` 与访问协议不匹配；HTTPS 场景必须 `COOKIE_SECURE=true` |
| 写接口 403 且带 Origin 提示 | 前端域名不在允许列表；检查 `PUBLIC_WEB_BASE_URL`                                |
| Bot 调用返回 202            | 正常：AI 写入转建议，需要人在页面上确认                                         |
| 迁移失败                    | 手工执行对应 SQL 并检查 `schema_migrations`，不要直接改已应用的迁移文件         |

## 5. 回滚

- 应用：`git revert` + 重新 `docker compose up -d --build`
- 数据库：迁移只前滚。回滚先备份（`pg_dump`），再按版本单独写反向 SQL，禁止删表了事
- Bot 令牌泄露：`POST /api/spaces/:id/bots/:botId/revoke` 立即失效，审计里可查该 Bot 的全部写入建议

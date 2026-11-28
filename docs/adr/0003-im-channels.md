# ADR-0003：IM 接入（飞书 / 企业微信 / 钉钉）

- 状态：accepted（二期实施）
- 日期：2026-11-27

## 决策

二期做 IM，但**先抽象、后适配**，且一期只留扩展点，不写 IM 代码。

1. 平台内定义统一出口：`Notifier`（发送消息）与 `InboundEvent`（接收回调），
   业务层只说「给某人/某群发一条带页面链接的通知」，不感知是哪家 IM。
2. **先做一家**：按团队实际主用 IM 决定（默认飞书）。三家协议差异大，同时上线只会得到三套半成品。
   优先级建议：飞书 → 企业微信 → 钉钉。理由是飞书的事件订阅与交互卡片最完整，做审批流最省事；
   企业微信覆盖面广但加解密与回调校验更繁琐；钉钉机器人易接入、应用级能力相对弱。
3. IM 只承担**通知与轻交互**，不承担写入：IM 里的 @Bot 仅支持只读查询与「创建草稿/待办」，
   任何落库的正文修改都必须回到 Web 完成二次确认——与「AI 写入走建议」保持同一原则。

## 关键差异（实施时以此为准）

|          | 飞书                                           | 企业微信                                            | 钉钉                                             |
| -------- | ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| 出站     | 自定义机器人 Webhook / 应用消息                | 应用消息 API                                        | 机器人 Webhook / 工作通知                        |
| 入站     | 事件订阅（回调 URL）                           | 回调 URL + 消息加解密                               | 机器人 Outgoing / 事件回调                       |
| 验签     | `X-Lark-Signature`（timestamp + nonce + body） | `msg_signature`（token + timestamp + nonce + 密文） | `timestamp + sign`（HMAC-SHA256，密钥 `SEC...`） |
| 加密     | Encrypt Key（AES）                             | AES-CBC + PKCS7（需企业 CorpID 校验）               | 部分场景需要                                     |
| 重放防护 | 依赖 timestamp 窗口                            | 依赖 timestamp 窗口                                 | 依赖 timestamp 窗口                              |
| 交互卡片 | 强（按钮回调、表单）                           | 一般                                                | 中                                               |

三家都要做同一件事：**验签 → 时间窗校验（±5 min）→ event_id 幂等去重 → 身份映射 → 处理**。
验签失败一律 403 且不记录正文，避免把伪造请求写进审计。

## 数据模型（二期新增）

```sql
-- 外部身份 ↔ Principal
CREATE TABLE external_identities (
  provider text NOT NULL,             -- lark | wecom | dingtalk
  external_user_id text NOT NULL,
  principal_id uuid NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, external_user_id)
);

-- 出站通知幂等 + 重试
CREATE TABLE notification_outbox (
  id uuid PRIMARY KEY,
  provider text NOT NULL,
  target text NOT NULL,               -- chat_id / user_id
  space_id uuid REFERENCES spaces(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending',  -- pending | sent | failed
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 入站事件去重（防重放）
CREATE TABLE im_events (
  id uuid PRIMARY KEY,
  provider text NOT NULL,
  event_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);
```

## 权限与安全

- IM 用户必须先绑定 Colla 账号；未绑定只回复「请先在 Colla 绑定」，不执行任何动作。
- 群机器人只能访问**该群绑定的空间**，绑定关系显式配置，不按群名猜。
- 敏感空间（`restricted` 页面所在空间）默认禁止推送到 IM；需要时逐空间开启，并只推标题 + 链接。
- 回调 URL 必须 HTTPS；不把 IM 的 token / secret 写进代码或镜像，只走环境变量。
- 出站失败重试有上限（5 次，指数退避），避免把故障放大成风暴。

## 后果

正面：二期不必为了「先支持三家」付出三倍联调成本；IM 只是入口，事实源仍在 Wiki。
负面：非主用 IM 的同事前期只能收到邮件/站内通知（二期先补站内 + 邮件兜底）。

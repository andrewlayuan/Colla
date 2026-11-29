-- 二期：Gitee Webhook 与工作项卡片
-- 约定：全部 IF NOT EXISTS，可重复执行；工作项正文是不可信的 Markdown 原文。

CREATE TABLE IF NOT EXISTS work_items (
  id uuid PRIMARY KEY,
  space_id uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  repo_id uuid NOT NULL REFERENCES repos (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('issue', 'pull_request')),
  external_number text NOT NULL,
  title text NOT NULL,
  body_md text NOT NULL DEFAULT '',
  state text NOT NULL,
  author_login text,
  -- 只接受 https 且主机属于 Gitee 域的链接，校验失败存 NULL
  html_url text,
  linked_page_id uuid REFERENCES pages (id) ON DELETE SET NULL,
  -- Gitee 侧更新时间：用于丢弃乱序到达的旧事件
  source_updated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo_id, kind, external_number)
);
CREATE INDEX IF NOT EXISTS work_items_space_idx ON work_items (space_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS work_item_comments (
  id uuid PRIMARY KEY,
  work_item_id uuid NOT NULL REFERENCES work_items (id) ON DELETE CASCADE,
  external_id text NOT NULL,
  author_login text,
  body_md text NOT NULL,
  html_url text,
  source_created_at timestamptz NOT NULL,
  UNIQUE (work_item_id, external_id)
);

-- 入站事件去重：与业务写入同一事务
CREATE TABLE IF NOT EXISTS webhook_events (
  id uuid PRIMARY KEY,
  provider text NOT NULL DEFAULT 'gitee',
  event_key text NOT NULL,
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_key)
);

-- Webhook 写审计用的系统 Principal：固定 id，无 user、无令牌、不属于任何空间
INSERT INTO principals (id, type, display_name, user_id, is_platform_admin)
VALUES ('00000000-0000-4000-8000-000000000001', 'system', 'Gitee Webhook', NULL, false)
ON CONFLICT (id) DO NOTHING;

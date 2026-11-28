-- Colla 一期数据模型
-- 约定：所有时间使用 timestamptz；软删除只用于 space / page；审计表 append-only。

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  gitee_id text NOT NULL UNIQUE,
  gitee_login text NOT NULL UNIQUE,
  name text,
  avatar_url text,
  email text,
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- 人 / Bot / 系统统一为 Principal：权限与审计只认 Principal
CREATE TABLE IF NOT EXISTS principals (
  id uuid PRIMARY KEY,
  type text NOT NULL CHECK (type IN ('human', 'bot', 'system')),
  display_name text NOT NULL,
  user_id uuid REFERENCES users (id) ON DELETE CASCADE,
  is_platform_admin boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT principals_human_needs_user CHECK ((type = 'human') = (user_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS principals_user_uniq ON principals (user_id) WHERE user_id IS NOT NULL;

-- Bot / MCP 客户端令牌：只存 sha256 摘要
CREATE TABLE IF NOT EXISTS api_tokens (
  id uuid PRIMARY KEY,
  principal_id uuid NOT NULL REFERENCES principals (id) ON DELETE CASCADE,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_by_principal_id uuid REFERENCES principals (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS api_tokens_principal_idx ON api_tokens (principal_id);

CREATE TABLE IF NOT EXISTS spaces (
  id uuid PRIMARY KEY,
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  template text NOT NULL DEFAULT 'blank',
  owner_principal_id uuid NOT NULL REFERENCES principals (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE IF NOT EXISTS space_members (
  space_id uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  principal_id uuid NOT NULL REFERENCES principals (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (space_id, principal_id)
);
-- 每个空间只有一个 owner
CREATE UNIQUE INDEX IF NOT EXISTS space_single_owner ON space_members (space_id) WHERE role = 'owner';
CREATE INDEX IF NOT EXISTS space_members_principal_idx ON space_members (principal_id);

CREATE TABLE IF NOT EXISTS pages (
  id uuid PRIMARY KEY,
  space_id uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  parent_id uuid REFERENCES pages (id) ON DELETE CASCADE,
  title text NOT NULL,
  slug text NOT NULL,
  content_html text NOT NULL DEFAULT '',
  visibility text NOT NULL DEFAULT 'space' CHECK (visibility IN ('space', 'restricted')),
  sort_order integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_by_principal_id uuid NOT NULL REFERENCES principals (id),
  updated_by_principal_id uuid REFERENCES principals (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS pages_slug_uniq
  ON pages (space_id, COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), slug)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS pages_space_idx ON pages (space_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS pages_parent_idx ON pages (parent_id);

CREATE TABLE IF NOT EXISTS page_versions (
  id uuid PRIMARY KEY,
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  version integer NOT NULL,
  title text NOT NULL,
  content_html text NOT NULL,
  author_principal_id uuid NOT NULL REFERENCES principals (id),
  author_type text NOT NULL CHECK (author_type IN ('human', 'bot', 'system')),
  change_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id, version)
);

CREATE TABLE IF NOT EXISTS page_grants (
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  principal_id uuid NOT NULL REFERENCES principals (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('editor', 'viewer')),
  PRIMARY KEY (page_id, principal_id)
);

-- AI / Bot 的正文修改以建议形式落地，由人确认后才进入正文
CREATE TABLE IF NOT EXISTS page_suggestions (
  id uuid PRIMARY KEY,
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  base_version integer NOT NULL,
  title text NOT NULL,
  content_html text NOT NULL,
  note text,
  author_principal_id uuid NOT NULL REFERENCES principals (id),
  author_type text NOT NULL CHECK (author_type IN ('human', 'bot', 'system')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  decided_by_principal_id uuid REFERENCES principals (id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS page_suggestions_page_idx ON page_suggestions (page_id, created_at DESC);

CREATE TABLE IF NOT EXISTS repos (
  id uuid PRIMARY KEY,
  space_id uuid NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  gitee_full_name text NOT NULL,
  name text NOT NULL,
  description text,
  responsibility text NOT NULL,
  owner_principal_id uuid REFERENCES principals (id) ON DELETE SET NULL,
  local_run text,
  conventions text,
  forbidden text,
  default_branch text NOT NULL DEFAULT 'main',
  archived boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS repos_space_name_uniq ON repos (space_id, lower(gitee_full_name));

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY,
  space_id uuid REFERENCES spaces (id) ON DELETE SET NULL,
  actor_principal_id uuid NOT NULL REFERENCES principals (id),
  actor_type text NOT NULL CHECK (actor_type IN ('human', 'bot', 'system')),
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_space_created_idx ON audit_logs (space_id, created_at DESC);

-- Gitee Token：AES-256-GCM 密文入库，密钥只在环境变量
CREATE TABLE IF NOT EXISTS gitee_tokens (
  principal_id uuid PRIMARY KEY REFERENCES principals (id) ON DELETE CASCADE,
  encrypted_token text NOT NULL,
  scope text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

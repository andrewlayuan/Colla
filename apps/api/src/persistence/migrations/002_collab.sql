-- 协同编辑的 Yjs 状态缓存。
-- 注意：正文的唯一事实来源仍是 pages.content_html；这里只是为了重连/重启后能续上 CRDT 历史。
-- 任何不经协同通道的正文写入（REST / 采纳 AI 建议）都会删除对应行，下次进入时从 content_html 重新播种。
CREATE TABLE IF NOT EXISTS page_collab_states (
  page_id uuid PRIMARY KEY REFERENCES pages (id) ON DELETE CASCADE,
  state bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

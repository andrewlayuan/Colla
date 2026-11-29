import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { WorkItemKind } from '@colla/shared';

/**
 * Gitee Webhook 载荷解析与归一化（纯函数，任何输入都不抛异常）。
 *
 * 事件名与字段路径是按 Gitee 行为做的假设，以 test/fixtures/gitee 下的真实抓包为准
 * （见计划 Task 11）；事件路由集中在 EVENT_ROUTES，字段路径集中在下面的 zod schema。
 */

export type ParsedWebhook =
  | {
      type: 'work_item';
      repoFullName: string;
      kind: WorkItemKind;
      externalNumber: string;
      title: string;
      bodyMd: string;
      state: string;
      authorLogin: string | null;
      htmlUrl: string | null;
      sourceUpdatedAt: string;
      action: string;
      eventKey: string;
    }
  | {
      type: 'comment';
      repoFullName: string;
      kind: WorkItemKind;
      externalNumber: string;
      externalId: string;
      authorLogin: string | null;
      bodyMd: string;
      htmlUrl: string | null;
      sourceCreatedAt: string;
      eventKey: string;
    }
  | { type: 'ignored'; reason: 'unknown_event' | 'malformed' | 'unsupported_target' };

const MALFORMED = { type: 'ignored', reason: 'malformed' } as const;

/** X-Gitee-Event 的取值 → 处理路由 */
const EVENT_ROUTES: Readonly<Record<string, 'issue' | 'pull_request' | 'note'>> = {
  'Issue Hook': 'issue',
  'Merge Request Hook': 'pull_request',
  'Note Hook': 'note',
};

/** noteable_type → 工作项类型；其余（Commit 等）一律 unsupported_target */
const NOTEABLE_KINDS: Readonly<Record<string, WorkItemKind>> = {
  Issue: 'issue',
  PullRequest: 'pull_request',
};

const MAX_TITLE_CHARS = 500;
const MAX_BODY_CHARS = 100_000;
const MAX_URL_LENGTH = 2000;

const REPO_FULL_NAME = /^[\w.-]+\/[\w.-]+$/;

/** Postgres 的 text / jsonb 不接受 NUL：Gitee 来源的所有落库文本入口都先剔除 */
const stripNul = (v: string): string => v.replace(/\u0000/g, '');
const str = z.string().transform(stripNul);

const textOrNull = z
  .string()
  .nullish()
  .transform((v) => {
    const clean = v ? stripNul(v) : '';
    return clean.trim() ? clean : null;
  });

const user = z.object({ login: textOrNull }).passthrough().nullish();

/** Gitee 编号：Issue 是字符串（I1ABCD），PR 是数字 */
const externalNumber = z
  .union([z.string().min(1), z.number().int()])
  .transform((v) => stripNul(String(v)))
  .refine((v) => v.length > 0, 'empty identifier');

/** 合理的时间范围：下限 2000 年，上限当前时间 + 1 天，防止伪造「未来时间」冻结乱序保护 */
const MIN_TIMESTAMP_MS = Date.UTC(2000, 0, 1);
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;

const timestamp = z.string().transform((v, ctx) => {
  const ms = Date.parse(v);
  if (Number.isNaN(ms) || ms < MIN_TIMESTAMP_MS || ms > Date.now() + MAX_FUTURE_SKEW_MS) {
    ctx.addIssue({ code: 'custom', message: 'invalid timestamp' });
    return z.NEVER;
  }
  return new Date(ms).toISOString();
});

const repository = z
  .object({
    full_name: z.string().nullish(),
    path_with_namespace: z.string().nullish(),
  })
  .passthrough();

const issueEvent = z
  .object({
    action: str.nullish(),
    repository,
    issue: z
      .object({
        number: externalNumber,
        title: str,
        body: str.nullish(),
        state: str,
        updated_at: timestamp,
        html_url: z.unknown(),
        user,
      })
      .passthrough(),
  })
  .passthrough();

const pullRequestEvent = z
  .object({
    action: str.nullish(),
    repository,
    pull_request: z
      .object({
        number: externalNumber,
        title: str,
        body: str.nullish(),
        state: str,
        merged: z.boolean().nullish(),
        updated_at: timestamp,
        html_url: z.unknown(),
        user,
      })
      .passthrough(),
  })
  .passthrough();

const noteEvent = z
  .object({
    action: str.nullish(),
    noteable_type: str,
    repository,
    note: str.nullish(),
    issue: z.object({ number: externalNumber }).passthrough().nullish(),
    pull_request: z.object({ number: externalNumber }).passthrough().nullish(),
    comment: z
      .object({
        id: externalNumber,
        body: str.nullish(),
        html_url: z.unknown(),
        created_at: timestamp,
        user,
      })
      .passthrough(),
  })
  .passthrough();

function clamp(value: string, maxChars: number): string {
  // 按码点截断，避免把代理对劈成两半
  const chars = [...value];
  return chars.length > maxChars ? chars.slice(0, maxChars).join('') : value;
}

function repoFullNameOf(repo: z.infer<typeof repository>): string | null {
  const name = repo.full_name || repo.path_with_namespace;
  return name && REPO_FULL_NAME.test(name) ? name : null;
}

/** 链接只接受 https 且主机在白名单内（精确匹配，不放行子域名），否则 null */
export function safeGiteeUrl(url: unknown, allowedHosts: string[]): string | null {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  return allowedHosts.some((h) => h.toLowerCase() === host) ? parsed.href : null;
}

function hashKey(...parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

function eventKeyOf(deliveryId: string | undefined, ...parts: string[]): string {
  const id = deliveryId?.trim();
  return id && id.length <= 200 ? id : hashKey(...parts);
}

function normalizeState(
  kind: WorkItemKind,
  raw: string,
  merged: boolean | null | undefined,
): string {
  const state = raw.trim().toLowerCase();
  if (kind === 'pull_request' && (merged === true || state === 'merged')) return 'merged';
  if (state === 'open' || state === 'closed') return state;
  // 不认识的状态保留原值；只输出状态值本身，不输出任何正文
  console.warn(`[webhook] unrecognized ${kind} state: ${raw.slice(0, 30)}`);
  return raw;
}

export function parseGiteeWebhook(input: {
  event: string | undefined;
  deliveryId: string | undefined;
  payload: unknown;
  allowedUrlHosts: string[];
}): ParsedWebhook {
  const route = input.event ? EVENT_ROUTES[input.event.trim()] : undefined;
  if (!route) return { type: 'ignored', reason: 'unknown_event' };
  const { payload, deliveryId, allowedUrlHosts } = input;

  if (route === 'issue') {
    const r = issueEvent.safeParse(payload);
    if (!r.success) return MALFORMED;
    const repoFullName = repoFullNameOf(r.data.repository);
    const title = r.data.issue.title.trim();
    if (!repoFullName || !title) return MALFORMED;
    const action = r.data.action ?? '';
    return {
      type: 'work_item',
      repoFullName,
      kind: 'issue',
      externalNumber: r.data.issue.number,
      title: clamp(title, MAX_TITLE_CHARS),
      bodyMd: clamp(r.data.issue.body ?? '', MAX_BODY_CHARS),
      state: normalizeState('issue', r.data.issue.state, null),
      authorLogin: r.data.issue.user?.login ?? null,
      htmlUrl: safeGiteeUrl(r.data.issue.html_url, allowedUrlHosts),
      sourceUpdatedAt: r.data.issue.updated_at,
      action,
      eventKey: eventKeyOf(
        deliveryId,
        route,
        repoFullName.toLowerCase(),
        r.data.issue.number,
        action,
        r.data.issue.updated_at,
      ),
    };
  }

  if (route === 'pull_request') {
    const r = pullRequestEvent.safeParse(payload);
    if (!r.success) return MALFORMED;
    const repoFullName = repoFullNameOf(r.data.repository);
    const pr = r.data.pull_request;
    const title = pr.title.trim();
    if (!repoFullName || !title) return MALFORMED;
    const action = r.data.action ?? '';
    return {
      type: 'work_item',
      repoFullName,
      kind: 'pull_request',
      externalNumber: pr.number,
      title: clamp(title, MAX_TITLE_CHARS),
      bodyMd: clamp(pr.body ?? '', MAX_BODY_CHARS),
      state: normalizeState('pull_request', pr.state, pr.merged),
      authorLogin: pr.user?.login ?? null,
      htmlUrl: safeGiteeUrl(pr.html_url, allowedUrlHosts),
      sourceUpdatedAt: pr.updated_at,
      action,
      eventKey: eventKeyOf(
        deliveryId,
        route,
        repoFullName.toLowerCase(),
        pr.number,
        action,
        pr.updated_at,
      ),
    };
  }

  const r = noteEvent.safeParse(payload);
  if (!r.success) return MALFORMED;
  const kind = NOTEABLE_KINDS[r.data.noteable_type];
  if (!kind) return { type: 'ignored', reason: 'unsupported_target' };
  const repoFullName = repoFullNameOf(r.data.repository);
  const target = kind === 'issue' ? r.data.issue : r.data.pull_request;
  if (!repoFullName || !target) return MALFORMED;
  const comment = r.data.comment;
  const action = r.data.action ?? '';
  return {
    type: 'comment',
    repoFullName,
    kind,
    externalNumber: target.number,
    externalId: comment.id,
    authorLogin: comment.user?.login ?? null,
    bodyMd: clamp(comment.body ?? r.data.note ?? '', MAX_BODY_CHARS),
    htmlUrl: safeGiteeUrl(comment.html_url, allowedUrlHosts),
    sourceCreatedAt: comment.created_at,
    eventKey: eventKeyOf(
      deliveryId,
      route,
      repoFullName.toLowerCase(),
      `${kind}:${target.number}`,
      comment.id,
      action,
      comment.created_at,
    ),
  };
}

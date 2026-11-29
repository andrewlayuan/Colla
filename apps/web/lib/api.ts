import { cookies } from 'next/headers';

const API = (process.env.API_INTERNAL_URL ?? 'http://localhost:8080').replace(/\/$/, '');

export const apiBaseUrl = API;

export interface Session {
  authenticated: boolean;
  principal?: {
    id: string;
    type: string;
    displayName: string;
    isPlatformAdmin: boolean;
  };
}

export interface Space {
  id: string;
  key: string;
  name: string;
  description: string | null;
  template: string;
  role: string;
  memberCount: number;
}

export interface Page {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  contentHtml: string;
  version: number;
  updatedAt: string;
  visibility: string;
  sortOrder: number;
  myRole?: string;
}

export interface Repo {
  id: string;
  giteeFullName: string;
  responsibility: string;
  defaultBranch: string;
  localRun: string | null;
  forbidden: string | null;
  ownerPrincipalId: string | null;
}

export interface WorkItem {
  id: string;
  spaceId: string;
  repoId: string;
  kind: 'issue' | 'pull_request';
  externalNumber: string;
  title: string;
  bodyMd: string;
  state: string;
  authorLogin: string | null;
  htmlUrl: string | null;
  linkedPageId: string | null;
  sourceUpdatedAt: string;
  createdAt: string;
  updatedAt: string;
  repoFullName: string;
  linkedPage: { id: string; title: string | null } | null;
}

export interface WorkItemComment {
  id: string;
  authorLogin: string | null;
  bodyMd: string;
  htmlUrl: string | null;
  sourceCreatedAt: string;
}

async function forwardingHeaders(): Promise<HeadersInit> {
  const store = await cookies();
  return { cookie: store.toString(), accept: 'application/json' };
}

async function apiGet<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API}${path}`, {
    headers: await forwardingHeaders(),
    cache: 'no-store',
  });
  if (res.status === 401 || res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${path} 返回 ${res.status}`);
  return (await res.json()) as T;
}

export async function getSession(): Promise<Session> {
  return (await apiGet<Session>('/api/session')) ?? { authenticated: false };
}

export async function listSpaces(): Promise<Space[]> {
  return (await apiGet<Space[]>('/api/spaces')) ?? [];
}

export async function getSpace(spaceId: string): Promise<Space | null> {
  return apiGet<Space>(`/api/spaces/${spaceId}`);
}

export async function listPages(spaceId: string): Promise<Page[]> {
  return (await apiGet<Page[]>(`/api/spaces/${spaceId}/pages`)) ?? [];
}

export async function getPage(pageId: string): Promise<Page | null> {
  return apiGet<Page>(`/api/pages/${pageId}`);
}

export async function listRepos(spaceId: string): Promise<Repo[]> {
  return (await apiGet<Repo[]>(`/api/spaces/${spaceId}/repos`)) ?? [];
}

export async function listWorkItems(
  spaceId: string,
  query: { kind?: string; state?: string } = {},
): Promise<WorkItem[]> {
  const params = new URLSearchParams({ limit: '100' });
  if (query.kind) params.set('kind', query.kind);
  if (query.state) params.set('state', query.state);
  return (await apiGet<WorkItem[]>(`/api/spaces/${spaceId}/work-items?${params}`)) ?? [];
}

export async function getWorkItem(
  spaceId: string,
  itemId: string,
): Promise<(WorkItem & { comments: WorkItemComment[] }) | null> {
  return apiGet(`/api/spaces/${spaceId}/work-items/${itemId}`);
}

export async function listAudit(
  spaceId: string,
): Promise<Array<{ id: string; action: string; actorType: string; createdAt: string }>> {
  return (await apiGet(`/api/spaces/${spaceId}/audit?limit=20`)) ?? [];
}

export async function apiSend(
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(await forwardingHeaders()),
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

export interface GiteeCandidate {
  fullName: string;
  name: string;
  description: string | null;
  defaultBranch: string;
  registered: boolean;
}

export type GiteeCandidatesResult =
  | { ok: true; page: number; hasMore: boolean; repos: GiteeCandidate[] }
  | { ok: false; status: number; message: string };

export async function listGiteeCandidates(
  spaceId: string,
  page: number,
): Promise<GiteeCandidatesResult> {
  const res = await fetch(`${API}/api/spaces/${spaceId}/gitee/repos?page=${page}`, {
    headers: await forwardingHeaders(),
    cache: 'no-store',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      message: (data as { error?: { message?: string } } | null)?.error?.message ?? '获取失败',
    };
  }
  return { ok: true, ...(data as { page: number; hasMore: boolean; repos: GiteeCandidate[] }) };
}

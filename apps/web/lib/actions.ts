'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { apiSend } from './api';

export async function createSpaceAction(formData: FormData): Promise<void> {
  const key = String(formData.get('key') ?? '').trim();
  const name = String(formData.get('name') ?? '').trim();
  const template = String(formData.get('template') ?? 'blank');

  const res = await apiSend('POST', '/api/spaces', { key, name, template });
  if (!res.ok) {
    const message =
      (res.data as { error?: { message?: string } } | null)?.error?.message ?? '创建空间失败';
    redirect(`/spaces?error=${encodeURIComponent(message)}`);
  }
  const id = (res.data as { id: string }).id;
  revalidatePath('/spaces');
  redirect(`/spaces/${id}`);
}

export async function createPageAction(spaceId: string, formData: FormData): Promise<void> {
  const title = String(formData.get('title') ?? '').trim();
  const contentHtml = String(formData.get('contentHtml') ?? '');
  const visibility = String(formData.get('visibility') ?? 'space');

  const res = await apiSend('POST', `/api/spaces/${spaceId}/pages`, {
    title,
    contentHtml,
    visibility,
  });
  if (!res.ok) {
    const message =
      (res.data as { error?: { message?: string } } | null)?.error?.message ?? '创建页面失败';
    redirect(`/spaces/${spaceId}?error=${encodeURIComponent(message)}`);
  }
  const page = res.data as { id: string };
  revalidatePath(`/spaces/${spaceId}`);
  redirect(`/spaces/${spaceId}?page=${page.id}`);
}

export async function savePageAction(
  spaceId: string,
  pageId: string,
  formData: FormData,
): Promise<void> {
  const title = String(formData.get('title') ?? '').trim();
  const contentHtml = String(formData.get('contentHtml') ?? '');
  const version = Number(formData.get('version') ?? '0');

  const res = await apiSend('PATCH', `/api/pages/${pageId}`, {
    title,
    contentHtml,
    ...(version > 0 ? { expectedVersion: version } : {}),
  });

  if (!res.ok) {
    const message =
      (res.data as { error?: { message?: string } } | null)?.error?.message ?? '保存失败';
    redirect(`/spaces/${spaceId}?page=${pageId}&error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/spaces/${spaceId}`);
  redirect(`/spaces/${spaceId}?page=${pageId}`);
}

export async function acceptSuggestionAction(
  spaceId: string,
  pageId: string,
  suggestionId: string,
): Promise<void> {
  await apiSend('POST', `/api/pages/${pageId}/suggestions/${suggestionId}/accept`);
  revalidatePath(`/spaces/${spaceId}`);
  redirect(`/spaces/${spaceId}?page=${pageId}`);
}

export async function importReposAction(spaceId: string, formData: FormData): Promise<void> {
  // 表单字段：repo = "owner/name|defaultBranch"，可多选；responsibility 为统一占位说明（可空）
  const picked = formData.getAll('repo').map(String);
  const repos = picked.slice(0, 50).map((value) => {
    const [giteeFullName = '', defaultBranch = 'main'] = value.split('|');
    return { giteeFullName, defaultBranch };
  });
  if (repos.length === 0) {
    redirect(`/spaces/${spaceId}/import?error=${encodeURIComponent('请至少选择一个仓库')}`);
  }
  const res = await apiSend('POST', `/api/spaces/${spaceId}/repos/import`, { repos });
  if (!res.ok) {
    const message =
      (res.data as { error?: { message?: string } } | null)?.error?.message ?? '导入失败';
    redirect(`/spaces/${spaceId}/import?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(`/spaces/${spaceId}`);
  redirect(`/spaces/${spaceId}?imported=${repos.length}`);
}

export async function linkWorkItemPageAction(
  spaceId: string,
  itemId: string,
  formData: FormData,
): Promise<void> {
  const pageId = String(formData.get('pageId') ?? '').trim();
  const base = `/spaces/${spaceId}/work-items/${itemId}`;

  const res = await apiSend('PUT', `/api/spaces/${spaceId}/work-items/${itemId}/link-page`, {
    pageId: pageId === '' ? null : pageId,
  });
  if (!res.ok) {
    const message =
      (res.data as { error?: { message?: string } } | null)?.error?.message ?? '关联失败';
    redirect(`${base}?error=${encodeURIComponent(message)}`);
  }
  revalidatePath(base);
  redirect(base);
}

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getSession, getSpace, getWorkItem, listPages, listSpaces } from '../../../../../lib/api';
import { linkWorkItemPageAction } from '../../../../../lib/actions';
import { Markdown } from '../../../../../components/markdown';

export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = { issue: 'Issue', pull_request: 'PR' };
const STATE_LABEL: Record<string, string> = { open: '打开', closed: '已关闭', merged: '已合并' };
const CAN_LINK = new Set(['owner', 'admin', 'editor']);

export default async function WorkItemPage({
  params,
  searchParams,
}: {
  params: Promise<{ spaceId: string; itemId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const session = await getSession();
  if (!session.authenticated) redirect('/login');

  const { spaceId, itemId } = await params;
  const query = await searchParams;
  const [space, item, mine] = await Promise.all([
    getSpace(spaceId),
    getWorkItem(spaceId, itemId),
    listSpaces(),
  ]);
  if (!space || !item) notFound();

  // GET /api/spaces/:id 不返回角色，角色只在列表接口里
  const role = mine.find((s) => s.id === spaceId)?.role ?? '';
  const canLink = CAN_LINK.has(role);
  const pages = canLink ? await listPages(spaceId) : [];

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <Link href={`/spaces/${spaceId}/work-items`} className="muted">
          ← 全部工作项
        </Link>
      </div>

      {query.error ? (
        <div className="notice" style={{ marginTop: 16 }}>
          {query.error}
        </div>
      ) : null}

      <article className="article" style={{ marginTop: 16 }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <h1>{item.title}</h1>
          <span className="badge">{STATE_LABEL[item.state] ?? item.state}</span>
        </div>
        <p className="meta">
          {KIND_LABEL[item.kind] ?? item.kind} · {item.repoFullName}#{item.externalNumber} · 作者{' '}
          {item.authorLogin ?? '未知'} · 更新于 {new Date(item.updatedAt).toLocaleString('zh-CN')}
          {item.htmlUrl ? (
            <>
              {' · '}
              <a href={item.htmlUrl} target="_blank" rel="noreferrer noopener">
                在 Gitee 打开
              </a>
            </>
          ) : null}
        </p>

        {item.bodyMd.trim() ? (
          <Markdown source={item.bodyMd} />
        ) : (
          <p className="empty" style={{ marginTop: 16 }}>
            没有正文。
          </p>
        )}

        <h2>关联 Wiki 页面</h2>
        {item.linkedPage ? (
          <p>
            {item.linkedPage.title === null ? (
              <span className="meta">（无权查看的页面）</span>
            ) : (
              <Link href={`/spaces/${spaceId}?page=${item.linkedPage.id}`}>
                {item.linkedPage.title}
              </Link>
            )}
          </p>
        ) : (
          <p className="meta">尚未关联。</p>
        )}
        {canLink ? (
          <form
            action={linkWorkItemPageAction.bind(null, spaceId, itemId)}
            className="row"
            style={{ alignItems: 'flex-end' }}
          >
            <select name="pageId" defaultValue={item.linkedPageId ?? ''}>
              <option value="">不关联</option>
              {pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.title}
                </option>
              ))}
            </select>
            <button className="primary" type="submit">
              保存关联
            </button>
          </form>
        ) : null}

        <h2>评论（{item.comments.length}）</h2>
        {item.comments.length === 0 ? (
          <p className="meta">暂无评论。</p>
        ) : (
          item.comments.map((comment) => (
            <div key={comment.id} className="repo-item">
              <div className="meta">
                {comment.authorLogin ?? '未知'} ·{' '}
                {new Date(comment.sourceCreatedAt).toLocaleString('zh-CN')}
              </div>
              <Markdown source={comment.bodyMd} />
            </div>
          ))
        )}
      </article>
    </>
  );
}

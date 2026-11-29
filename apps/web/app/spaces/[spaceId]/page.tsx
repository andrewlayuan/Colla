import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { sanitizeRichText } from '@colla/shared';
import { getPage, getSession, getSpace, listPages, listRepos } from '../../../lib/api';
import { createPageAction, savePageAction } from '../../../lib/actions';
import { flattenPages } from '../../../lib/tree';
import { CollabEditor } from '../../../components/collab-editor';

export const dynamic = 'force-dynamic';

export default async function SpacePage({
  params,
  searchParams,
}: {
  params: Promise<{ spaceId: string }>;
  searchParams: Promise<{ page?: string; error?: string }>;
}) {
  const session = await getSession();
  if (!session.authenticated) redirect('/login');

  const { spaceId } = await params;
  const query = await searchParams;

  const space = await getSpace(spaceId);
  if (!space) notFound();

  const [pages, repos] = await Promise.all([listPages(spaceId), listRepos(spaceId)]);
  const tree = flattenPages(pages);
  const current = query.page ? await getPage(query.page) : null;
  const activePage = current && current.spaceId === spaceId ? current : null;
  const fallback = activePage ?? (tree.length > 0 ? await getPage(tree[0]!.page.id) : null);
  const html = fallback ? sanitizeRichText(fallback.contentHtml) : '';

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>{space.name}</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            key = {space.key} · 模板 {space.template} · 你的角色 {space.role}
          </p>
        </div>
        <Link href="/spaces" className="muted">
          ← 全部空间
        </Link>
      </div>

      {query.error ? (
        <div className="notice" style={{ marginTop: 16 }}>
          {query.error}
        </div>
      ) : null}

      <div className="layout-split" style={{ marginTop: 20 }}>
        <aside className="sidebar">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <strong style={{ fontSize: 13 }}>页面</strong>
            <span className="meta">{pages.length}</span>
          </div>
          <ul className="tree">
            {tree.map(({ page, depth }) => (
              <li key={page.id} style={{ paddingLeft: depth * 12 }}>
                <Link
                  href={`/spaces/${spaceId}?page=${page.id}`}
                  className={fallback?.id === page.id ? 'active' : ''}
                  title={page.title}
                >
                  {page.title}
                </Link>
              </li>
            ))}
          </ul>

          <details style={{ marginTop: 14 }}>
            <summary>+ 新建页面</summary>
            <form action={createPageAction.bind(null, spaceId)} style={{ marginTop: 8 }}>
              <input name="title" required maxLength={200} placeholder="页面标题" />
              <select name="visibility" defaultValue="space" style={{ marginTop: 8 }}>
                <option value="space">空间成员可见</option>
                <option value="restricted">受限（需单独授权）</option>
              </select>
              <textarea
                name="contentHtml"
                placeholder="<p>正文（HTML，服务端会做白名单过滤）</p>"
                style={{ marginTop: 8, minHeight: 120 }}
              />
              <button className="primary" type="submit" style={{ marginTop: 8, width: '100%' }}>
                创建
              </button>
            </form>
          </details>
        </aside>

        <div>
          {fallback ? (
            <article className="article">
              <div
                className="row"
                style={{
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                }}
              >
                <h1>{fallback.title}</h1>
                <span className="badge neutral">v{fallback.version}</span>
              </div>
              <p className="meta">
                最后更新 {new Date(fallback.updatedAt).toLocaleString('zh-CN')}
                {fallback.visibility === 'restricted' ? ' · 受限页面' : ''}
              </p>

              {html ? (
                <div dangerouslySetInnerHTML={{ __html: html }} />
              ) : (
                <p className="empty" style={{ marginTop: 16 }}>
                  这页还没有内容。
                </p>
              )}

              {session.principal && session.principal.type === 'human' ? (
                <CollabEditor
                  key={fallback.id}
                  pageId={fallback.id}
                  userId={session.principal.id}
                  userName={session.principal.displayName}
                />
              ) : null}

              <details>
                <summary>普通编辑（单人，带版本冲突检测）</summary>
                <form action={savePageAction.bind(null, spaceId, fallback.id)}>
                  <input type="hidden" name="version" value={fallback.version} />
                  <label htmlFor="title">标题</label>
                  <input
                    id="title"
                    name="title"
                    defaultValue={fallback.title}
                    required
                    maxLength={200}
                  />
                  <label htmlFor="contentHtml">正文（HTML）</label>
                  <textarea
                    id="contentHtml"
                    name="contentHtml"
                    defaultValue={fallback.contentHtml}
                  />
                  <p className="hint">
                    保存时携带版本号 {fallback.version}
                    ：若别人已经改过，会提示冲突而不是覆盖。
                  </p>
                  <button className="primary" type="submit" style={{ marginTop: 10 }}>
                    保存
                  </button>
                </form>
              </details>
            </article>
          ) : (
            <div className="empty">这个空间还没有页面。</div>
          )}

          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 20 }}>
            <Link href={`/spaces/${spaceId}/work-items`} className="muted">
              工作项 →
            </Link>
          </div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>仓库（{repos.length}）</h2>
            <Link href={`/spaces/${spaceId}/import`} className="muted">
              从 Gitee 导入 →
            </Link>
          </div>
          {repos.length === 0 ? (
            <div className="empty">
              还没有登记仓库。仓库地图是 Agent 定位代码的入口，建议先用批量导入把 Gitee
              仓库拉进来，再补职责与禁区。
            </div>
          ) : (
            <div className="card">
              {repos.map((repo) => (
                <div key={repo.id} className="repo-item">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="repo-name">{repo.giteeFullName}</span>
                    <span className="badge neutral">{repo.defaultBranch}</span>
                  </div>
                  <div className="meta">{repo.responsibility}</div>
                  {repo.localRun ? <div className="meta">本地运行：{repo.localRun}</div> : null}
                  {repo.forbidden ? <div className="meta">禁区：{repo.forbidden}</div> : null}
                </div>
              ))}
            </div>
          )}

          <p className="hint">
            Agent 接入：在空间里创建一个 Bot（默认只读），把令牌配到 CodeBuddy 的 MCP 里，
            它就能读取这里的仓库地图、手册与 ADR；AI 的修改会以建议形式回到这里，由人确认。
          </p>
        </div>
      </div>
    </>
  );
}

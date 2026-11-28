import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getSession, getSpace, listGiteeCandidates } from '../../../../lib/api';
import { importReposAction } from '../../../../lib/actions';

export const dynamic = 'force-dynamic';

export default async function ImportReposPage({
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

  const page = Math.max(1, Number.parseInt(query.page ?? '1', 10) || 1);
  const result = await listGiteeCandidates(spaceId, page);

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>从 Gitee 导入仓库</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            空间：{space.name}。导入只登记骨架，职责、负责人、禁区请随后补全；已登记的不会被覆盖。
          </p>
        </div>
        <Link href={`/spaces/${spaceId}`} className="muted">
          ← 返回空间
        </Link>
      </div>

      {query.error ? (
        <div className="notice" style={{ marginTop: 16 }}>
          {query.error}
        </div>
      ) : null}

      {!result.ok ? (
        <div className="notice" style={{ marginTop: 16 }}>
          {result.status === 409 ? (
            <>
              {result.message}。 <a href="/auth/gitee/start?redirect=/spaces">重新授权</a>
            </>
          ) : result.status === 403 ? (
            '你在该空间没有登记仓库的权限（需要 editor 及以上，且必须是人类账号）。'
          ) : (
            result.message
          )}
        </div>
      ) : result.repos.length === 0 ? (
        <div className="empty" style={{ marginTop: 16 }}>
          这一页没有仓库。
        </div>
      ) : (
        <form
          action={importReposAction.bind(null, spaceId)}
          className="card"
          style={{ marginTop: 16 }}
        >
          {result.repos.map((repo) => (
            <label
              key={repo.fullName}
              className="repo-item"
              style={{
                display: 'block',
                margin: 0,
                color: 'inherit',
                opacity: repo.registered ? 0.55 : 1,
              }}
            >
              <div className="row">
                <input
                  type="checkbox"
                  name="repo"
                  value={`${repo.fullName}|${repo.defaultBranch}`}
                  disabled={repo.registered}
                  style={{ width: 'auto' }}
                />
                <span className="repo-name">{repo.fullName}</span>
                <span className="badge neutral">{repo.defaultBranch}</span>
                {repo.registered ? <span className="badge">已登记</span> : null}
              </div>
              {repo.description ? (
                <div className="meta" style={{ marginLeft: 26 }}>
                  {repo.description}
                </div>
              ) : null}
            </label>
          ))}
          <div className="row" style={{ justifyContent: 'space-between', marginTop: 14 }}>
            <span className="meta">
              第 {result.page} 页
              {result.page > 1 ? (
                <>
                  {' · '}
                  <Link href={`/spaces/${spaceId}/import?page=${result.page - 1}`}>上一页</Link>
                </>
              ) : null}
              {result.hasMore ? (
                <>
                  {' · '}
                  <Link href={`/spaces/${spaceId}/import?page=${result.page + 1}`}>下一页</Link>
                </>
              ) : null}
            </span>
            <button className="primary" type="submit">
              导入所选
            </button>
          </div>
        </form>
      )}
    </>
  );
}

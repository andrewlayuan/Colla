import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getSession, getSpace, listWorkItems } from '../../../../lib/api';

export const dynamic = 'force-dynamic';

const KIND_LABEL: Record<string, string> = { issue: 'Issue', pull_request: 'PR' };
const STATE_LABEL: Record<string, string> = { open: '打开', closed: '已关闭', merged: '已合并' };

export default async function WorkItemsPage({
  params,
  searchParams,
}: {
  params: Promise<{ spaceId: string }>;
  searchParams: Promise<{ kind?: string; state?: string }>;
}) {
  const session = await getSession();
  if (!session.authenticated) redirect('/login');

  const { spaceId } = await params;
  const query = await searchParams;
  const space = await getSpace(spaceId);
  if (!space) notFound();

  const kind = query.kind === 'issue' || query.kind === 'pull_request' ? query.kind : '';
  const state = ['open', 'closed', 'merged'].includes(query.state ?? '') ? query.state! : '';
  const items = await listWorkItems(spaceId, { kind, state });

  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h1>工作项</h1>
          <p className="subtitle" style={{ marginBottom: 0 }}>
            空间：{space.name}。来自 Gitee Webhook 的 Issue 与 PR，只读展示。
          </p>
        </div>
        <Link href={`/spaces/${spaceId}`} className="muted">
          ← 返回空间
        </Link>
      </div>

      <form method="get" className="row" style={{ margin: '16px 0', alignItems: 'flex-end' }}>
        <div>
          <label htmlFor="kind">类型</label>
          <select id="kind" name="kind" defaultValue={kind}>
            <option value="">全部</option>
            <option value="issue">Issue</option>
            <option value="pull_request">PR</option>
          </select>
        </div>
        <div>
          <label htmlFor="state">状态</label>
          <select id="state" name="state" defaultValue={state}>
            <option value="">全部</option>
            <option value="open">打开</option>
            <option value="closed">已关闭</option>
            <option value="merged">已合并</option>
          </select>
        </div>
        <button type="submit">筛选</button>
      </form>

      {items.length === 0 ? (
        <div className="empty">
          还没有工作项。在 Gitee 仓库里配置 Webhook 后，Issue 与 PR 会出现在这里。
        </div>
      ) : (
        <div className="card">
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr className="meta" style={{ textAlign: 'left' }}>
                <th>类型</th>
                <th>标题</th>
                <th>状态</th>
                <th>仓库</th>
                <th>作者</th>
                <th>更新时间</th>
                <th>Gitee</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span className="badge neutral">{KIND_LABEL[item.kind] ?? item.kind}</span>
                  </td>
                  <td>
                    <Link href={`/spaces/${spaceId}/work-items/${item.id}`}>{item.title}</Link>
                  </td>
                  <td>
                    <span className="badge">{STATE_LABEL[item.state] ?? item.state}</span>
                  </td>
                  <td>
                    {item.repoFullName}#{item.externalNumber}
                  </td>
                  <td>{item.authorLogin ?? '—'}</td>
                  <td className="meta">{new Date(item.updatedAt).toLocaleString('zh-CN')}</td>
                  <td>
                    {item.htmlUrl ? (
                      <a href={item.htmlUrl} target="_blank" rel="noreferrer noopener">
                        打开
                      </a>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

import { DevLogin } from '../../components/dev-login';
import { getSession } from '../../lib/api';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const session = await getSession();
  if (session.authenticated) redirect('/spaces');

  return (
    <div className="login-wrap">
      <h1>登录 Colla</h1>
      <p className="subtitle">
        用 Gitee 账号登录。登录后即可访问团队空间；Bot 与 MCP 客户端使用独立令牌，权限与审计同源。
      </p>
      <a href="/auth/gitee/start?redirect=/spaces">
        <button className="primary" style={{ width: '100%' }}>
          使用 Gitee 登录
        </button>
      </a>
      {process.env.NODE_ENV !== 'production' ? <DevLogin /> : null}
    </div>
  );
}

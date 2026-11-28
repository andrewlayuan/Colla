'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

/** 仅在非生产环境显示：不依赖 Gitee 也能本地跑通 */
export function DevLogin() {
  const router = useRouter();
  const [login, setLogin] = useState('dev');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setPending(true);
    setError(null);
    const res = await fetch('/auth/dev-login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login }),
    });
    setPending(false);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      setError(body?.error?.message ?? '登录失败');
      return;
    }
    router.push('/spaces');
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="card" style={{ marginTop: 18 }}>
      <strong style={{ fontSize: 14 }}>本地开发登录</strong>
      <p className="hint" style={{ marginTop: 4 }}>
        仅 test / development 环境可用，生产环境该接口不存在。
      </p>
      <label htmlFor="login">Gitee 登录名</label>
      <input id="login" value={login} onChange={(e) => setLogin(e.target.value)} maxLength={60} />
      {error ? (
        <p className="notice" style={{ marginTop: 10 }}>
          {error}
        </p>
      ) : null}
      <button
        className="primary"
        type="submit"
        disabled={pending}
        style={{ marginTop: 14, width: '100%' }}
      >
        {pending ? '登录中…' : '进入'}
      </button>
    </form>
  );
}

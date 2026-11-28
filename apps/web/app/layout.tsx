import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Colla · 团队协同研发平台',
  description: 'Wiki 为唯一事实来源，人和 Agent 共用同一套上下文、权限与审计',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <header className="topbar">
          <Link href="/spaces" className="brand">
            <span className="brand-mark">C</span>
            <span>Colla</span>
          </Link>
          <nav className="topnav">
            <Link href="/spaces">空间</Link>
            <a href="/api/session" className="muted" target="_blank" rel="noreferrer">
              会话
            </a>
          </nav>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}

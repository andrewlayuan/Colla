import ReactMarkdown from 'react-markdown';

/**
 * 渲染来自 Gitee 的 Markdown（不可信输入）。
 * 刻意不引入 rehype-raw：原始 HTML 一律当文本处理；不自定义 urlTransform：
 * 沿用默认实现，剔除 javascript: 等危险协议的链接。
 * 图片改为文字链接，避免查看工作项时向任意外部主机发起请求。
 */
export function Markdown({ source }: { source: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        components={{
          a: ({ href, children }) =>
            href ? (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          img: ({ src, alt }) =>
            typeof src === 'string' && src ? (
              <a href={src} target="_blank" rel="noreferrer noopener">
                [图片{alt ? `：${alt}` : ''}]
              </a>
            ) : (
              <span>[图片{alt ? `：${alt}` : ''}]</span>
            ),
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}

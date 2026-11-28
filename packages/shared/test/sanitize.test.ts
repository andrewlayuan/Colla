import { describe, expect, it } from 'vitest';
import { htmlToText, sanitizeRichText } from '../src/sanitize.js';

describe('sanitizeRichText', () => {
  it('保留白名单结构', () => {
    const out = sanitizeRichText('<h2>标题</h2><ul><li>一</li><li><strong>二</strong></li></ul>');
    expect(out).toBe('<h2>标题</h2><ul><li>一</li><li><strong>二</strong></li></ul>');
  });

  it('剥离 script 与事件处理器', () => {
    const out = sanitizeRichText(
      '<p>ok</p><script>alert(1)</script><img src="/a.png" onerror="alert(1)">',
    );
    expect(out).not.toContain('script');
    expect(out).not.toContain('onerror');
    expect(out).toContain('ok');
  });

  it('剥离 iframe / style / 表单等非白名单标签', () => {
    const out = sanitizeRichText(
      '<iframe src="https://evil.example"></iframe><style>body{display:none}</style><form action="/x"><input name="a"></form>',
    );
    expect(out).toBe('');
  });

  it('拒绝 javascript: 与 data: 链接', () => {
    const out = sanitizeRichText(
      '<a href="javascript:alert(1)">x</a><a href="data:text/html,<svg onload=alert(1)>">y</a>',
    );
    expect(out).not.toContain('javascript:');
    expect(out).not.toContain('data:');
  });

  it('拒绝协议相对 URL，外链强制 noopener + nofollow', () => {
    const out = sanitizeRichText(
      '<a href="//evil.example/x">rel</a><a href="https://gitee.com">g</a>',
    );
    expect(out).not.toContain('//evil.example');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).toContain('target="_blank"');
  });

  it('图片只允许 http(s) 且在标签上加固', () => {
    const out = sanitizeRichText(
      '<img src="https://cdn.example/a.png" alt="图"><img src="javascript:alert(1)">',
    );
    expect(out).toContain('loading="lazy"');
    expect(out).toContain('referrerpolicy="no-referrer"');
    expect(out).toContain('alt="图"');
    expect(out).not.toContain('javascript:');
  });

  it('空字符串与 null 安全', () => {
    expect(sanitizeRichText('')).toBe('');
    expect(sanitizeRichText(undefined as unknown as string)).toBe('');
  });

  it('表格保留结构属性，内联样式一律丢弃', () => {
    const out = sanitizeRichText(
      '<table><tr><th colspan="2">头</th></tr><tr><td style="color:red">值</td></tr></table>',
    );
    expect(out).toContain('colspan="2"');
    expect(out).not.toContain('style=');
  });
});

describe('htmlToText', () => {
  it('去标签、折叠空白，保留段落分隔', () => {
    const text = htmlToText('<h1>标题</h1><p>第一段&nbsp;内容</p>\n\n\n<p>第二段</p>');
    expect(text).toBe('标题第一段 内容\n\n第二段');
    expect(text).not.toContain('<');
  });

  it('脚本内容不进入纯文本', () => {
    expect(htmlToText('<p>保留</p><script>alert(1)</script>')).toBe('保留');
  });
});

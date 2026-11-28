import { describe, expect, it } from 'vitest';
import { sanitizeRichText } from '@colla/shared';
import * as Y from 'yjs';
import {
  collabDocumentName,
  findUnsupportedTags,
  pageIdFromDocumentName,
} from '../src/index.js';
import { htmlToYDoc, yDocToHtml } from '../src/server.js';

describe('HTML <-> Yjs 往返', () => {
  it('基础结构无损', () => {
    const html =
      '<h1>标题</h1><p>正文 <strong>粗</strong> <em>斜</em> <code>c</code></p>' +
      '<ul><li><p>一</p></li><li><p>二</p></li></ul><blockquote><p>引</p></blockquote>';
    expect(yDocToHtml(htmlToYDoc(html))).toBe(html);
  });

  it('表格、链接、图片、高亮保留', () => {
    const html =
      '<table><tbody><tr><th colspan="1" rowspan="1"><p>H</p></th></tr><tr><td colspan="1" rowspan="1"><p>c</p></td></tr></tbody></table>' +
      '<p><a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com">x</a> <mark>h</mark> <sub>2</sub><sup>3</sup></p>' +
      '<img src="https://example.com/a.png" alt="a">';
    // 入库前一定会过 sanitizer，这里验证的是最终形态
    const out = sanitizeRichText(yDocToHtml(htmlToYDoc(html)));
    expect(out).toContain('<table>');
    expect(out).not.toContain('style=');
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain('<mark>h</mark>');
    expect(out).toContain('<sub>2</sub>');
    expect(out).toContain('src="https://example.com/a.png"');
  });

  it('空页面也能播种', () => {
    expect(yDocToHtml(htmlToYDoc(''))).toBe('<p></p>');
  });

  it('二次往返稳定（不会越存越变）', () => {
    const once = yDocToHtml(htmlToYDoc('<p>a</p><pre><code>x = 1</code></pre>'));
    expect(yDocToHtml(htmlToYDoc(once))).toBe(once);
  });

  it('经 sanitizer 后的最终 HTML 二次往返稳定', () => {
    const html =
      '<table><tbody><tr><th><p>H</p></th></tr><tr><td><p>c</p></td></tr></tbody></table><p><mark>m</mark></p>';
    const once = sanitizeRichText(yDocToHtml(htmlToYDoc(html)));
    const twice = sanitizeRichText(yDocToHtml(htmlToYDoc(once)));
    expect(twice).toBe(once);
  });

  it('状态编码后可在另一个 Doc 还原', () => {
    const a = htmlToYDoc('<p>hello</p>');
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(yDocToHtml(b)).toBe('<p>hello</p>');
  });

  it('客户端塞进来的未知节点不会被渲染成任意标签', () => {
    const doc = new Y.Doc();
    const frag = doc.getXmlFragment('default');
    const evil = new Y.XmlElement('script');
    evil.insert(0, [new Y.XmlText('alert(1)')]);
    frag.insert(0, [evil]);
    let html = '';
    try {
      html = yDocToHtml(doc);
    } catch {
      // 抛错也可以：调用方会放弃这次快照
    }
    expect(html).not.toContain('<script');
  });
});

describe('不支持格式检测', () => {
  it('支持的标签通过', () => {
    expect(findUnsupportedTags('<h1>a</h1><p><a href="x">b</a></p><table><tr><td>c</td></tr></table>')).toEqual([]);
  });
  it('details / figure 等会被识别，页面应回退到 REST 编辑', () => {
    expect(findUnsupportedTags('<details><summary>s</summary><p>x</p></details><figure><img src="a"></figure>')).toEqual([
      'details',
      'figure',
      'summary',
    ]);
  });
});

describe('文档名', () => {
  const id = '3f2b1c9e-7a44-4a1e-9d52-0a1b2c3d4e5f';
  it('往返', () => {
    expect(pageIdFromDocumentName(collabDocumentName(id))).toBe(id);
  });
  it('非法前缀 / 非 UUID 被拒绝', () => {
    expect(pageIdFromDocumentName(id)).toBeNull();
    expect(pageIdFromDocumentName('page:../../etc/passwd')).toBeNull();
    expect(pageIdFromDocumentName('space:' + id)).toBeNull();
  });
});

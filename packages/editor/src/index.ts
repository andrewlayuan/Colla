import type { Extensions } from '@tiptap/core';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';

/** Yjs 文档里存放正文的 XmlFragment 名，TipTap Collaboration 扩展默认也是它 */
export const COLLAB_FIELD = 'default';

/** 协同文档名：服务端据此还原页面 ID，客户端不能自选其他前缀 */
export const COLLAB_DOC_PREFIX = 'page:';

export function collabDocumentName(pageId: string): string {
  return `${COLLAB_DOC_PREFIX}${pageId}`;
}

export function pageIdFromDocumentName(name: string): string | null {
  if (!name.startsWith(COLLAB_DOC_PREFIX)) return null;
  const id = name.slice(COLLAB_DOC_PREFIX.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
}

/**
 * 前后端共用的编辑器 schema（不含 Collaboration / Caret，它们依赖运行环境）。
 * 服务端用同一份扩展把 HTML <-> Yjs 互转，保证两端结构一致。
 *
 * 注意：协同编辑自带撤销栈（yUndo），必须关闭 StarterKit 自带的 undoRedo。
 */
export function editorExtensions(): Extensions {
  return [
    StarterKit.configure({
      undoRedo: false,
      link: {
        openOnClick: false,
        autolink: true,
        defaultProtocol: 'https',
        protocols: ['mailto'],
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      },
    }),
    Highlight,
    Subscript,
    Superscript,
    Image.configure({ allowBase64: false, inline: false }),
    Table.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
  ];
}

/** 编辑器 schema 能无损承载的标签（sanitizer 白名单的子集 + 纯容器标签） */
const SUPPORTED_TAGS = new Set([
  'p',
  'div',
  'span',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'mark',
  'sub',
  'sup',
  'a',
  'img',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
]);

/**
 * 找出编辑器无法无损承载的标签。非空时该页不进入协同（否则首次加载会静默丢内容），
 * 继续走 REST 编辑。输入应为已过 sanitizer 的 HTML。
 */
export function findUnsupportedTags(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)) {
    const tag = match[1]!.toLowerCase();
    if (!SUPPORTED_TAGS.has(tag)) found.add(tag);
  }
  return [...found].sort();
}

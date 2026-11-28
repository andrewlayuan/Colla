import { getSchema } from '@tiptap/core';
import { generateHTML, generateJSON } from '@tiptap/html/server';
import {
  prosemirrorJSONToYDoc,
  yXmlFragmentToProseMirrorRootNode,
} from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import { COLLAB_FIELD, editorExtensions } from './index.js';

export { COLLAB_FIELD, collabDocumentName, findUnsupportedTags, pageIdFromDocumentName } from './index.js';

const extensions = editorExtensions();
const schema = getSchema(extensions);

/** 页面 HTML（应已过 sanitizer）→ Yjs 文档，用于首次进入协同时播种 */
export function htmlToYDoc(html: string): Y.Doc {
  const json = generateJSON(html || '<p></p>', extensions);
  return prosemirrorJSONToYDoc(schema, json, COLLAB_FIELD);
}

/**
 * Yjs 文档 → HTML。客户端传来的 Yjs 内容不可信：这里只按 schema 渲染，
 * 调用方仍必须再过 sanitizeRichText 才能入库。
 */
export function yDocToHtml(doc: Y.Doc): string {
  const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment(COLLAB_FIELD), schema);
  return generateHTML(root.toJSON(), extensions);
}

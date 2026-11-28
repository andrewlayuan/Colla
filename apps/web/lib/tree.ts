export interface PageLike {
  id: string;
  parentId: string | null;
  title: string;
  sortOrder: number;
}

export interface TreeItem<T extends PageLike> {
  page: T;
  depth: number;
}

/** 扁平页面列表 → 带层级的顺序列表（父节点缺失按根处理） */
export function flattenPages<T extends PageLike>(pages: T[]): TreeItem<T>[] {
  const ids = new Set(pages.map((p) => p.id));
  const byParent = new Map<string | null, T[]>();
  for (const page of pages) {
    const parent = page.parentId && ids.has(page.parentId) ? page.parentId : null;
    const bucket = byParent.get(parent) ?? [];
    bucket.push(page);
    byParent.set(parent, bucket);
  }
  for (const bucket of byParent.values()) {
    bucket.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
  }

  const out: TreeItem<T>[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number): void => {
    for (const page of byParent.get(parent) ?? []) {
      if (seen.has(page.id)) continue;
      seen.add(page.id);
      out.push({ page, depth });
      walk(page.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const page of pages) if (!seen.has(page.id)) out.push({ page, depth: 0 });
  return out;
}

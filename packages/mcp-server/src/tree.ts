export interface PageNode {
  id: string;
  title: string;
  parentId: string | null;
  sortOrder: number;
}

export interface TreeItem<T extends PageNode> {
  page: T;
  depth: number;
}

/**
 * 把扁平的页面列表按 parentId 还原成树，供 Agent 读大纲。
 * 父节点缺失（或数据异常成环）时按根节点处理，保证不会丢页面。
 */
export function flattenTree<T extends PageNode>(pages: T[]): TreeItem<T>[] {
  const byParent = new Map<string | null, T[]>();
  const ids = new Set(pages.map((p) => p.id));

  for (const page of pages) {
    const parent = page.parentId && ids.has(page.parentId) ? page.parentId : null;
    const bucket = byParent.get(parent) ?? [];
    bucket.push(page);
    byParent.set(parent, bucket);
  }
  for (const bucket of byParent.values()) {
    bucket.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
  }

  const result: TreeItem<T>[] = [];
  const visited = new Set<string>();

  const walk = (parentId: string | null, depth: number): void => {
    for (const page of byParent.get(parentId) ?? []) {
      if (visited.has(page.id)) continue;
      visited.add(page.id);
      result.push({ page, depth });
      walk(page.id, depth + 1);
    }
  };

  walk(null, 0);

  // 环或孤立节点兜底
  for (const page of pages) {
    if (!visited.has(page.id)) {
      visited.add(page.id);
      result.push({ page, depth: 0 });
    }
  }
  return result;
}

export function renderOutline<T extends PageNode>(pages: T[]): string {
  return flattenTree(pages)
    .map(({ page, depth }) => `${'  '.repeat(depth)}- ${page.title} (${page.id})`)
    .join('\n');
}

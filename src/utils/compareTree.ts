// Generic directory-tree builder shared by the 빠른 비교 (VobCompareView) and
// 코드 비교 (VobCompareFullPanel) result lists: both show "which files
// differ" as a path-keyed list that can run into the thousands for a large
// VOB pair, and a flat list makes any one subtree (e.g. everything under
// one touched module) take as much scroll space as everything else combined.
// A collapsed-by-default folder tree keeps an entire untouched-by-the-user
// subtree down to one line instead.
export interface CompareTreeNode<F> {
  name: string;
  fullPath: string;
  isFolder: boolean;
  file?: F;
  children: Record<string, CompareTreeNode<F>>;
}

export function buildCompareTree<F extends { filePath: string }>(files: F[]): CompareTreeNode<F> {
  const root: CompareTreeNode<F> = { name: '', fullPath: '', isFolder: true, children: {} };
  for (const f of files) {
    const parts = f.filePath.replace(/^\/+/, '').split('/');
    let current = root;
    let accumulated = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const isFile = i === parts.length - 1;
      accumulated += (accumulated ? '/' : '') + part;
      if (!current.children[part]) {
        current.children[part] = { name: part, fullPath: accumulated, isFolder: !isFile, children: {} };
      }
      current = current.children[part];
      if (isFile) current.file = f;
    }
  }
  return root;
}

export function sortedChildKeys<F>(node: CompareTreeNode<F>): string[] {
  return Object.keys(node.children).sort((a, b) => {
    const aFolder = node.children[a].isFolder;
    const bFolder = node.children[b].isFolder;
    if (aFolder !== bFolder) return aFolder ? -1 : 1;
    return a.localeCompare(b);
  });
}

export function countTreeFiles<F>(node: CompareTreeNode<F>): number {
  if (!node.isFolder) return 1;
  let count = 0;
  for (const key of Object.keys(node.children)) count += countTreeFiles(node.children[key]);
  return count;
}

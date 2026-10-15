// Pure folder grouping for the Packages view "tree" mode (no vscode import).

export interface FolderPackage {
  name: string;
  /** Path relative to the workspace root, forward slashes. */
  relativePath: string;
}

/** Directory grouping node (folder tree mode only). */
export interface FolderNode<P extends FolderPackage = FolderPackage> {
  kind: 'folder';
  /** Relative directory path, e.g. "apps" or "packages/tools". */
  path: string;
  name: string;
  folders: FolderNode<P>[];
  packages: P[];
}

/** Group packages by their parent directories (e.g. apps/, packages/). */
export function buildFolderTree<P extends FolderPackage>(pkgs: P[]): FolderNode<P> {
  const root: FolderNode<P> = { kind: 'folder', path: '', name: '', folders: [], packages: [] };
  for (const pkg of pkgs) {
    const segments = pkg.relativePath.split('/').filter(Boolean);
    segments.pop(); // the package directory itself
    let node = root;
    let acc = '';
    for (const seg of segments) {
      acc = acc ? `${acc}/${seg}` : seg;
      let child = node.folders.find((f) => f.name === seg);
      if (!child) {
        child = { kind: 'folder', path: acc, name: seg, folders: [], packages: [] };
        node.folders.push(child);
      }
      node = child;
    }
    node.packages.push(pkg);
  }
  const sort = (n: FolderNode<P>) => {
    n.folders.sort((a, b) => a.name.localeCompare(b.name));
    n.packages.sort((a, b) => a.name.localeCompare(b.name));
    n.folders.forEach(sort);
  };
  sort(root);
  return root;
}

export function findFolder<P extends FolderPackage>(node: FolderNode<P>, path: string): FolderNode<P> | undefined {
  if (node.path === path) return node;
  for (const f of node.folders) {
    const found = findFolder(f, path);
    if (found) return found;
  }
  return undefined;
}

export function countPackages(node: FolderNode<any>): number {
  return node.packages.length + node.folders.reduce((n, f) => n + countPackages(f), 0);
}

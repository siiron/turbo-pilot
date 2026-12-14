import * as vscode from 'vscode';
import type { PackageNode, TaskNode } from '../../core/args';
import { config, type TurboPilot } from '../../core/context';
import { type PackageTask, ROOT_PACKAGE, type TurboPackage, type TurboWorkspace } from '../../core/types';
import { getPackageTasks } from '../../core/workspaceLoader';
import { buildFolderTree, countPackages, findFolder, type FolderNode as GenericFolderNode } from './folderTree';
import { formatPackageTooltipMarkdown, formatTaskTooltipParts } from './viewPresentation';

export type FolderNode = GenericFolderNode<TurboPackage>;

export type PackagesTreeNode = PackageNode | TaskNode | FolderNode;

export type ViewMode = 'list' | 'tree';

function packageIcon(pkg: TurboPackage, hasRunning: boolean): vscode.ThemeIcon {
  if (hasRunning) return new vscode.ThemeIcon('loading~spin');
  if (pkg.isRoot) return new vscode.ThemeIcon('root-folder', new vscode.ThemeColor('charts.purple'));
  return new vscode.ThemeIcon('package');
}

function packageDescription(pkg: TurboPackage, mode: ViewMode): string {
  if (pkg.isRoot) return ROOT_PACKAGE;
  return mode === 'tree' ? (pkg.version ?? '') : pkg.relativePath;
}

function taskIcon(task: PackageTask, running: boolean): vscode.ThemeIcon {
  if (running) return new vscode.ThemeIcon('loading~spin');
  if (!task.inTurboJson) return new vscode.ThemeIcon('terminal', new vscode.ThemeColor('descriptionForeground'));
  if (!task.command) return new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('disabledForeground'));
  if (task.definition?.persistent) return new vscode.ThemeIcon('server-process', new vscode.ThemeColor('charts.blue'));
  return new vscode.ThemeIcon('tools', new vscode.ThemeColor('charts.green'));
}

function buildTaskTooltip(tc: TurboPilot, pkg: TurboPackage, task: PackageTask): vscode.MarkdownString {
  const parts = formatTaskTooltipParts(pkg, task, tc.workspace.current?.packageManager);
  const md = new vscode.MarkdownString(undefined, true);
  md.supportThemeIcons = true;
  md.appendMarkdown(parts.header);
  if (parts.command) md.appendCodeblock(parts.command, 'shell');
  md.appendMarkdown(parts.body);
  return md;
}

export class PackagesTreeProvider implements vscode.TreeDataProvider<PackagesTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<PackagesTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  /** Task ids ("pkg#task") currently running from the Packages view / CodeLens. */
  private running = new Set<string>();

  constructor(private readonly tc: TurboPilot) {
    this.disposables.push(
      tc.workspace.onDidChange(() => this.refresh()),
      tc.runs.onDidChange(() => {
        const next = new Set(tc.runs.running.map((r) => r.label));
        if (next.size !== this.running.size || [...next].some((l) => !this.running.has(l))) {
          this.running = next;
          this.refresh();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('turboPilot.packagesViewMode') || e.affectsConfiguration('turboPilot.showRootTasks')) this.refresh();
      }),
    );
  }

  get viewMode(): ViewMode {
    return config<ViewMode>('packagesViewMode', 'list') === 'tree' ? 'tree' : 'list';
  }

  refresh() {
    this.emitter.fire(undefined);
  }

  getChildren(element?: PackagesTreeNode): PackagesTreeNode[] {
    const ws = this.tc.workspace.current;
    if (!ws) return [];
    if (!element) return this.rootChildren(ws);
    if (element.kind === 'folder') {
      return [...element.folders, ...element.packages.map((pkg) => ({ kind: 'package', pkg }) as PackageNode)];
    }
    if (element.kind === 'package') {
      const pkg = ws.packages.find((p) => p.name === element.pkg.name) ?? element.pkg;
      return getPackageTasks(ws, pkg).map((task) => ({ kind: 'task', pkg, task }) as TaskNode);
    }
    return [];
  }

  getParent(element: PackagesTreeNode): PackagesTreeNode | undefined {
    const ws = this.tc.workspace.current;
    if (!ws) return undefined;
    if (element.kind === 'task') return { kind: 'package', pkg: element.pkg };
    if (this.viewMode === 'list') return undefined;
    const rel = element.kind === 'package' ? element.pkg.relativePath : element.path;
    const parentDir = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    if (!parentDir || (element.kind === 'package' && element.pkg.isRoot)) return undefined;
    return findFolder(buildFolderTree(this.packagesFor(ws)), parentDir);
  }

  getTreeItem(element: PackagesTreeNode): vscode.TreeItem {
    switch (element.kind) {
      case 'folder':
        return this.folderItem(element);
      case 'package':
        return this.packageItem(element.pkg);
      case 'task':
        return this.taskItem(element.pkg, element.task);
    }
  }

  private packagesFor(ws: TurboWorkspace): TurboPackage[] {
    return ws.packages.filter((p) => !p.isRoot);
  }

  private rootChildren(ws: TurboWorkspace): PackagesTreeNode[] {
    const out: PackagesTreeNode[] = [];
    const root = ws.packages.find((p) => p.isRoot);
    if (root && config('showRootTasks', true)) out.push({ kind: 'package', pkg: root });
    const pkgs = this.packagesFor(ws);
    if (this.viewMode === 'tree') {
      const tree = buildFolderTree(pkgs);
      out.push(...tree.folders, ...tree.packages.map((pkg) => ({ kind: 'package', pkg }) as PackageNode));
    } else {
      out.push(...pkgs.map((pkg) => ({ kind: 'package', pkg }) as PackageNode));
    }
    return out;
  }

  private folderItem(folder: FolderNode): vscode.TreeItem {
    const item = new vscode.TreeItem(folder.name, vscode.TreeItemCollapsibleState.Expanded);
    item.id = `folder:${folder.path}`;
    item.iconPath = vscode.ThemeIcon.Folder;
    item.resourceUri = this.tc.workspace.current ? vscode.Uri.joinPath(vscode.Uri.file(this.tc.workspace.current.root), folder.path) : undefined;
    item.description = `${countPackages(folder)} packages`;
    item.contextValue = 'folder';
    item.tooltip = folder.path;
    return item;
  }

  private packageItem(pkg: TurboPackage): vscode.TreeItem {
    const ws = this.tc.workspace.current;
    const tasks = ws ? getPackageTasks(ws, pkg) : [];
    const collapsible = tasks.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
    const item = new vscode.TreeItem(pkg.isRoot ? 'Workspace root' : pkg.name, collapsible);
    item.id = `pkg:${pkg.name}`;
    item.contextValue = pkg.isRoot ? 'package-root' : 'package';
    const hasRunning = [...this.running].some((l) => l.startsWith(`${pkg.name}#`));
    item.iconPath = packageIcon(pkg, hasRunning);
    item.description = packageDescription(pkg, this.viewMode);

    const md = new vscode.MarkdownString(undefined, true);
    md.supportThemeIcons = true;
    md.appendMarkdown(formatPackageTooltipMarkdown(pkg, tasks));
    item.tooltip = md;
    item.resourceUri = vscode.Uri.file(pkg.absPath);
    return item;
  }

  private taskItem(pkg: TurboPackage, task: PackageTask): vscode.TreeItem {
    const item = new vscode.TreeItem(task.taskName, vscode.TreeItemCollapsibleState.None);
    item.id = `task:${task.taskId}`;
    item.contextValue = task.inTurboJson ? 'task-turbo' : 'task-script';
    item.iconPath = taskIcon(task, this.running.has(task.taskId));

    const parts: string[] = [];
    if (!task.inTurboJson) parts.push('script');
    parts.push(task.command ?? 'no script in package.json');
    item.description = parts.join(' · ');

    item.tooltip = buildTaskTooltip(this.tc, pkg, task);
    item.command = { command: 'turboPilot.goToTaskDefinition', title: 'Go to Task Definition', arguments: [{ kind: 'task', pkg, task } as TaskNode] };
    return item;
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
  }
}

import * as vscode from 'vscode';
import type { PackageNode, TaskNode } from '../../core/args';
import { config, TurboConsole } from '../../core/context';
import { PackageTask, ROOT_PACKAGE, TurboPackage, TurboWorkspace } from '../../core/types';
import { getPackageTasks } from '../../core/workspaceLoader';
import { buildFolderTree, countPackages, findFolder, FolderNode as GenericFolderNode } from './folderTree';
import { packageTaskInvocation } from './runArgs';

export type FolderNode = GenericFolderNode<TurboPackage>;

export type PackagesTreeNode = PackageNode | TaskNode | FolderNode;

export type ViewMode = 'list' | 'tree';

export class PackagesTreeProvider implements vscode.TreeDataProvider<PackagesTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<PackagesTreeNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  /** Task ids ("pkg#task") currently running from the Packages view / CodeLens. */
  private running = new Set<string>();

  constructor(private readonly tc: TurboConsole) {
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
        if (e.affectsConfiguration('turboConsole.packagesViewMode') || e.affectsConfiguration('turboConsole.showRootTasks')) this.refresh();
      }),
    );
  }

  get viewMode(): ViewMode {
    return config<ViewMode>('packagesViewMode', 'list') === 'tree' ? 'tree' : 'list';
  }

  refresh() {
    this.emitter.fire();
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
    const ws = this.tc.workspace.current!;
    const tasks = getPackageTasks(ws, pkg);
    const item = new vscode.TreeItem(pkg.isRoot ? 'Workspace root' : pkg.name, tasks.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    item.id = `pkg:${pkg.name}`;
    item.contextValue = pkg.isRoot ? 'package-root' : 'package';
    const hasRunning = [...this.running].some((l) => l.startsWith(`${pkg.name}#`));
    item.iconPath = hasRunning
      ? new vscode.ThemeIcon('loading~spin')
      : new vscode.ThemeIcon(pkg.isRoot ? 'root-folder' : 'package', pkg.isRoot ? new vscode.ThemeColor('charts.purple') : undefined);
    item.description = pkg.isRoot ? ROOT_PACKAGE : this.viewMode === 'tree' ? pkg.version ?? '' : pkg.relativePath;

    const md = new vscode.MarkdownString(undefined, true);
    md.supportThemeIcons = true;
    md.appendMarkdown(`$(${pkg.isRoot ? 'root-folder' : 'package'}) **${escapeMd(pkg.isRoot ? 'Workspace root (//)' : pkg.name)}**`);
    if (pkg.version) md.appendMarkdown(` \`${pkg.version}\``);
    md.appendMarkdown(`\n\n$(folder) \`${pkg.relativePath || '.'}\``);
    if (pkg.turboJsonPath) md.appendMarkdown(`  ·  $(json) package turbo.json`);
    md.appendMarkdown(`\n\n$(checklist) ${tasks.length} task${tasks.length === 1 ? '' : 's'} (${tasks.filter((t) => t.inTurboJson).length} in turbo.json)`);
    if (!pkg.isRoot) {
      md.appendMarkdown(`\n\n**Depends on:** ${pkg.dependencies.length ? pkg.dependencies.map((d) => `\`${escapeMd(d)}\``).join(', ') : '_none_'}`);
      md.appendMarkdown(`\n\n**Dependents:** ${pkg.dependents.length ? pkg.dependents.map((d) => `\`${escapeMd(d)}\``).join(', ') : '_none_'}`);
    }
    item.tooltip = md;
    item.resourceUri = vscode.Uri.file(pkg.absPath);
    return item;
  }

  private taskItem(pkg: TurboPackage, task: PackageTask): vscode.TreeItem {
    const item = new vscode.TreeItem(task.taskName, vscode.TreeItemCollapsibleState.None);
    item.id = `task:${task.taskId}`;
    const isTurbo = task.inTurboJson;
    item.contextValue = isTurbo ? 'task-turbo' : 'task-script';
    const def = task.definition;
    const running = this.running.has(task.taskId);
    let icon: vscode.ThemeIcon;
    if (running) icon = new vscode.ThemeIcon('loading~spin');
    else if (!isTurbo) icon = new vscode.ThemeIcon('terminal', new vscode.ThemeColor('descriptionForeground'));
    else if (!task.command) icon = new vscode.ThemeIcon('circle-outline', new vscode.ThemeColor('disabledForeground'));
    else if (def?.persistent) icon = new vscode.ThemeIcon('server-process', new vscode.ThemeColor('charts.blue'));
    else icon = new vscode.ThemeIcon('tools', new vscode.ThemeColor('charts.green'));
    item.iconPath = icon;

    const parts: string[] = [];
    if (!isTurbo) parts.push('script');
    if (task.command) parts.push(task.command);
    else parts.push('no script in package.json');
    item.description = parts.join(' · ');

    item.tooltip = taskTooltip(this.tc, pkg, task);
    item.command = { command: 'turboConsole.goToTaskDefinition', title: 'Go to Task Definition', arguments: [{ kind: 'task', pkg, task } as TaskNode] };
    return item;
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}

export function taskTooltip(tc: TurboConsole, pkg: TurboPackage, task: PackageTask): vscode.MarkdownString {
  const ws = tc.workspace.current;
  const md = new vscode.MarkdownString(undefined, true);
  md.supportThemeIcons = true;
  md.appendMarkdown(`$(${task.inTurboJson ? 'tools' : 'terminal'}) **${escapeMd(task.taskId)}**\n\n`);
  if (task.command) md.appendCodeblock(task.command, 'shell');
  else md.appendMarkdown(`_No \`${escapeMd(task.taskName)}\` script in package.json — turbo will skip it for this package._\n\n`);
  const def = task.definition;
  if (task.inTurboJson && def) {
    const rows: string[] = [];
    rows.push(`| | |`, `|:--|:--|`);
    rows.push(`| **turbo.json key** | \`${escapeMd(task.definitionKey ?? task.taskName)}\` |`);
    if (def.description) rows.push(`| **Description** | ${escapeMd(String(def.description))} |`);
    rows.push(`| **dependsOn** | ${fmtList(def.dependsOn)} |`);
    rows.push(`| **outputs** | ${fmtList(def.outputs)} |`);
    if (def.inputs) rows.push(`| **inputs** | ${fmtList(def.inputs)} |`);
    if (def.env?.length) rows.push(`| **env** | ${fmtList(def.env)} |`);
    rows.push(`| **cache** | ${def.cache === false ? '$(circle-slash) disabled' : '$(check) enabled'} |`);
    if (def.persistent) rows.push(`| **persistent** | $(check) long-running |`);
    if (def.interactive) rows.push(`| **interactive** | $(check) |`);
    if (def.with?.length) rows.push(`| **with** | ${fmtList(def.with)} |`);
    md.appendMarkdown(rows.join('\n') + '\n\n');
  } else if (!task.inTurboJson) {
    md.appendMarkdown(`$(info) Not defined in turbo.json — runs as a plain package script (no caching / orchestration).\n\n`);
  }
  if (ws) {
    const inv = packageTaskInvocation(pkg, task, ws.packageManager);
    const cmd = inv.kind === 'turbo' ? `turbo ${inv.args.join(' ')}` : `${inv.command} ${inv.args.join(' ')}`;
    md.appendMarkdown(`$(play) \`${escapeMd(cmd)}\``);
  }
  return md;
}

function fmtList(v: string[] | undefined): string {
  if (!v || !v.length) return '_none_';
  return v.map((x) => `\`${escapeMd(x)}\``).join(', ');
}

function escapeMd(s: string): string {
  return s.replace(/[\\`*_{}[\]<>|]/g, (c) => `\\${c}`);
}


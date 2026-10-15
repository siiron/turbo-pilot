import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';

interface CommandEntry {
  label: string;
  command: string;
  icon: string;
  tooltip?: string;
  /** Only shown when the predicate returns true. */
  when?: (tc: TurboConsole) => boolean;
}

interface Group {
  id: string;
  label: string;
  icon: string;
  entries: CommandEntry[];
  collapsed?: boolean;
}

export const COMMON_COMMAND_GROUPS: Group[] = [
  {
    id: 'run',
    label: 'Run',
    icon: 'play',
    entries: [
      { label: 'Run Task…', command: 'turboConsole.runTask', icon: 'play', tooltip: 'turbo run <task> — pick a task and packages' },
      { label: 'Run Task with Options…', command: 'turboConsole.runTaskWithOptions', icon: 'settings-gear', tooltip: 'Build a `turbo run` command with a form (filters, concurrency, cache options…)' },
      { label: 'Run Affected…', command: 'turboConsole.runAffected', icon: 'git-compare', tooltip: 'turbo run <task> --affected' },
      { label: 'Watch…', command: 'turboConsole.watchTask', icon: 'eye', tooltip: 'turbo watch <task>' },
      { label: 'Run Custom Command…', command: 'turboConsole.runCustomCommand', icon: 'terminal', tooltip: 'Run any turbo command in a terminal' },
    ],
  },
  {
    id: 'generate',
    label: 'Generate & Migrate',
    icon: 'sparkle',
    entries: [
      { label: 'Generate…', command: 'turboConsole.generate', icon: 'new-file', tooltip: 'turbo gen — run a custom generator' },
      { label: 'New Package / App…', command: 'turboConsole.generateWorkspace', icon: 'new-folder', tooltip: 'turbo gen workspace' },
      { label: 'Migrate / Upgrade…', command: 'turboConsole.migrate', icon: 'arrow-up', tooltip: 'Upgrade Turborepo and run codemods (@turbo/codemod)' },
    ],
  },
  {
    id: 'graphs',
    label: 'Graphs',
    icon: 'type-hierarchy',
    entries: [
      { label: 'Package Graph', command: 'turboConsole.showPackageGraph', icon: 'type-hierarchy' },
      { label: 'Task Graph…', command: 'turboConsole.showTaskGraph', icon: 'git-merge' },
      { label: 'Affected Graph', command: 'turboConsole.showAffectedGraph', icon: 'git-compare' },
    ],
  },
  {
    id: 'workspace',
    label: 'Workspace',
    icon: 'repo',
    entries: [
      { label: 'Prune…', command: 'turboConsole.prune', icon: 'package', tooltip: 'turbo prune — create a pruned subset of the monorepo (e.g. for Docker)' },
      { label: 'Turbo Info', command: 'turboConsole.info', icon: 'info', tooltip: 'turbo info — environment and version details' },
      { label: 'Devtools', command: 'turboConsole.devtools', icon: 'browser', tooltip: 'turbo devtools — visualize the package graph in the browser' },
      { label: 'Select Workspace…', command: 'turboConsole.selectWorkspace', icon: 'folder-library', when: (tc) => tc.workspace.allRoots.length > 1 },
      { label: 'Show Output Log', command: 'turboConsole.showOutput', icon: 'output' },
    ],
  },
  {
    id: 'cache',
    label: 'Cache',
    icon: 'database',
    collapsed: true,
    entries: [
      { label: 'Remote Cache: Login', command: 'turboConsole.login', icon: 'sign-in', tooltip: 'turbo login' },
      { label: 'Remote Cache: Link Repository', command: 'turboConsole.link', icon: 'link', tooltip: 'turbo link' },
      { label: 'Show Run Summary…', command: 'turboConsole.showRunSummary', icon: 'preview' },
      { label: 'Clear Local Cache…', command: 'turboConsole.clearLocalCache', icon: 'trash' },
    ],
  },
  {
    id: 'daemon',
    label: 'Daemon',
    icon: 'server-process',
    collapsed: true,
    entries: [
      { label: 'Daemon Status', command: 'turboConsole.daemonStatus', icon: 'pulse' },
      { label: 'Restart Daemon', command: 'turboConsole.daemonRestart', icon: 'debug-restart' },
      { label: 'Stop Daemon', command: 'turboConsole.daemonStop', icon: 'debug-stop' },
      { label: 'Clean Daemon', command: 'turboConsole.daemonClean', icon: 'clear-all' },
    ],
  },
];

type Node = { kind: 'empty' } | { kind: 'group'; group: Group } | { kind: 'entry'; entry: CommandEntry; groupId: string };

export class CommonCommandsProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly tc: TurboConsole) {}

  refresh() {
    this.emitter.fire();
  }

  dispose() {
    this.emitter.dispose();
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (!node) {
      if (!(await this.tc.workspace.get())) return [{ kind: 'empty' }];
      return COMMON_COMMAND_GROUPS.map((group) => ({ kind: 'group', group }));
    }
    if (node.kind === 'group') {
      return node.group.entries.filter((e) => !e.when || e.when(this.tc)).map((entry) => ({ kind: 'entry', entry, groupId: node.group.id }));
    }
    return [];
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'empty') {
      const item = new vscode.TreeItem('No Turborepo workspace found', vscode.TreeItemCollapsibleState.None);
      item.description = 'click to refresh';
      item.tooltip = 'Open a folder that contains a root turbo.json.';
      item.iconPath = new vscode.ThemeIcon('info');
      item.command = { command: 'turboConsole.refresh', title: 'Refresh' };
      return item;
    }
    if (node.kind === 'group') {
      const item = new vscode.TreeItem(
        node.group.label,
        node.group.collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded,
      );
      item.id = `group:${node.group.id}`;
      item.iconPath = new vscode.ThemeIcon(node.group.icon);
      item.contextValue = 'commonCommandGroup';
      return item;
    }
    const e = node.entry;
    const item = new vscode.TreeItem(e.label, vscode.TreeItemCollapsibleState.None);
    item.id = `cmd:${node.groupId}:${e.command}`;
    item.iconPath = new vscode.ThemeIcon(e.icon);
    item.tooltip = e.tooltip ?? e.label;
    item.command = { command: e.command, title: e.label };
    item.contextValue = 'commonCommand';
    return item;
  }
}

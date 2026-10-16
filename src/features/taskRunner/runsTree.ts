import * as vscode from 'vscode';
import type { TurboPilot } from '../../core/context';
import { toCommandLine } from '../../core/process';
import type { RunRecord } from '../../core/taskRunService';
import { formatDuration, formatRelativeTime } from './format';

export interface RunNode {
  kind: 'run';
  rec: RunRecord;
}

/** "Running & Recent Tasks" view backed by {@link TurboPilot.runs}. */
export class RunsTreeProvider implements vscode.TreeDataProvider<RunNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<RunNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  private ticker: NodeJS.Timeout | undefined;
  view: vscode.TreeView<RunNode> | undefined;

  constructor(private readonly tc: TurboPilot) {
    this.disposables.push(tc.runs.onDidChange(() => this.refresh()));
  }

  refresh() {
    this.emitter.fire();
    this.updateTicker();
    if (this.view) {
      const running = this.tc.runs.running.length;
      this.view.badge = running ? { value: running, tooltip: `${running} running turbo task${running === 1 ? '' : 's'}` } : undefined;
      this.view.message = this.tc.runs.all.length
        ? undefined
        : 'No tasks have been run yet. Run a task from the Packages view, the ▶ CodeLens in package.json / turbo.json, or "Turbo: Run Task…".';
    }
  }

  /** Re-render once per second while something runs so durations stay live. */
  private updateTicker() {
    const anyRunning = this.tc.runs.running.length > 0;
    // Only re-render while the view is on screen; a hidden view re-reads its items when shown.
    if (anyRunning && !this.ticker) this.ticker = setInterval(() => this.view?.visible !== false && this.emitter.fire(), 1000);
    else if (!anyRunning && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  getChildren(element?: RunNode): RunNode[] {
    if (element) return [];
    const all = this.tc.runs.all;
    const running = all.filter((r) => r.status === 'running');
    const finished = all.filter((r) => r.status !== 'running').sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt));
    return [...running, ...finished].map((rec) => ({ kind: 'run', rec }));
  }

  getTreeItem({ rec }: RunNode): vscode.TreeItem {
    const item = new vscode.TreeItem(rec.label, vscode.TreeItemCollapsibleState.None);
    item.id = `run:${rec.id}`;
    item.contextValue = rec.status === 'running' ? 'run-running' : 'run-finished';
    const now = Date.now();
    switch (rec.status) {
      case 'running':
        item.iconPath = new vscode.ThemeIcon('loading~spin');
        item.description = `running · ${formatDuration(now - rec.startedAt)}`;
        break;
      case 'succeeded':
        item.iconPath = new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
        item.description = `${formatDuration((rec.endedAt ?? now) - rec.startedAt)} · ${formatRelativeTime(rec.endedAt ?? rec.startedAt, now)}`;
        break;
      case 'failed':
        item.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
        item.description = `failed${rec.exitCode !== undefined ? ` (exit ${rec.exitCode})` : ''} · ${formatDuration((rec.endedAt ?? now) - rec.startedAt)} · ${formatRelativeTime(rec.endedAt ?? rec.startedAt, now)}`;
        break;
      default:
        item.iconPath = new vscode.ThemeIcon('circle-slash', new vscode.ThemeColor('disabledForeground'));
        item.description = `stopped · ${formatRelativeTime(rec.endedAt ?? rec.startedAt, now)}`;
    }
    const md = new vscode.MarkdownString(undefined, true);
    md.supportThemeIcons = true;
    md.appendMarkdown(`**${rec.label.replace(/[\\`*_[\]<>]/g, '\\$&')}**\n\n`);
    const cmd = rec.turboArgs ? `turbo ${rec.turboArgs.join(' ')}` : rec.command ? toCommandLine(rec.command.command, rec.command.args) : rec.label;
    md.appendCodeblock(cmd, 'shell');
    md.appendMarkdown(`$(folder) \`${vscode.workspace.asRelativePath(rec.cwd, true) || rec.cwd}\`\n\n`);
    md.appendMarkdown(`$(clock) Started ${new Date(rec.startedAt).toLocaleString()}`);
    if (rec.endedAt) md.appendMarkdown(` · took ${formatDuration(rec.endedAt - rec.startedAt)}`);
    if (rec.exitCode !== undefined) md.appendMarkdown(`\n\nExit code: \`${rec.exitCode}\``);
    item.tooltip = md;
    if (rec.status === 'running') {
      item.command = { command: 'turboPilot.showTaskTerminal', title: 'Show Terminal', arguments: [{ kind: 'run', rec } as RunNode] };
    }
    return item;
  }

  dispose() {
    if (this.ticker) clearInterval(this.ticker);
    this.disposables.forEach((d) => d.dispose());
  }
}

/** Status bar item showing the number of running turbo tasks (hidden when none). */
export function createRunsStatusBar(tc: TurboPilot): vscode.Disposable {
  const item = vscode.window.createStatusBarItem('turboPilot.runningTasks', vscode.StatusBarAlignment.Left, 50);
  item.name = 'Turbo: Running Tasks';
  item.command = 'turboPilot.tasks.focus';
  const update = () => {
    const running = tc.runs.running;
    if (!running.length) {
      item.hide();
      return;
    }
    item.text = `$(loading~spin) turbo: ${running.length} running`;
    const md = new vscode.MarkdownString(undefined, true);
    md.supportThemeIcons = true;
    md.appendMarkdown(`**Running turbo tasks**\n\n`);
    for (const r of running.slice(0, 10)) md.appendMarkdown(`- $(play) ${r.label.replace(/[\\`*_[\]<>]/g, '\\$&')}\n`);
    if (running.length > 10) md.appendMarkdown(`- … and ${running.length - 10} more\n`);
    md.appendMarkdown(`\nClick to show Running & Recent Tasks`);
    item.tooltip = md;
    item.show();
  };
  update();
  const sub = tc.runs.onDidChange(update);
  return vscode.Disposable.from(item, sub);
}

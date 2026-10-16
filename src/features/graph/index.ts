import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { config } from '../../core/context';
import { packageFromArg, taskFromArg } from '../../core/args';
import { getPackageTasks } from '../../core/workspaceLoader';
import { ROOT_PACKAGE, TurboWorkspace } from '../../core/types';
import { TurboWebviewPanel } from '../../core/webviewPanel';
import { affectedQuery, buildPackageGraphModel, buildTaskGraphModel, parseAffected, taskGraphArgs } from './model';
import type { GraphHostMessage, GraphWebviewMessage } from './protocol';
import { runPackageTask } from './runTask';

type Panel = TurboWebviewPanel<GraphWebviewMessage, GraphHostMessage>;

class GraphPanelController {
  private panel: Panel | undefined;

  constructor(private readonly tc: TurboPilot) {}

  /** Open (or reveal) the single graph panel. */
  async open(): Promise<Panel | undefined> {
    const ws = await this.tc.workspace.require();
    if (!ws) return undefined;
    const [panel, created] = TurboWebviewPanel.createOrShow<GraphWebviewMessage, GraphHostMessage>(this.tc.extension.extensionUri, {
      viewType: 'turboPilot.graph',
      title: 'Turbo Graph',
      entry: 'graph',
      iconPath: vscode.Uri.joinPath(this.tc.extension.extensionUri, 'media', 'turbo.svg'),
    });
    if (created) {
      this.panel = panel;
      // While hidden, defer: the webview may react with a task-graph dry run.
      const sub = this.tc.workspace.onDidChange(() => panel.runWhenVisible('workspace', () => this.postWorkspace(this.tc.workspace.current)));
      panel.onDispose(() => {
        sub.dispose();
        if (this.panel === panel) this.panel = undefined;
      });
      panel.onReady(() => this.postWorkspace(this.tc.workspace.current));
      panel.onMessage((msg) => this.handle(msg));
    }
    return panel;
  }

  post(msg: GraphHostMessage) {
    this.panel?.post(msg);
  }

  private postWorkspace(ws: TurboWorkspace | undefined) {
    if (!this.panel) return;
    const graph = ws
      ? buildPackageGraphModel(ws, (name) => {
          const pkg = ws.packages.find((p) => p.name === name);
          return pkg ? getPackageTasks(ws, pkg) : [];
        })
      : null;
    this.panel.post({ type: 'workspace', graph, affectedBase: config('affectedBase', '') || 'main' });
  }

  private async handle(msg: GraphWebviewMessage) {
    switch (msg.type) {
      case 'loadTaskGraph':
        return this.loadTaskGraph(msg.requestId, msg.tasks, msg.packages);
      case 'loadAffected':
        return this.loadAffected();
      case 'runTask': {
        const ws = await this.tc.workspace.require();
        if (ws) await runPackageTask(this.tc, ws, msg.package, msg.task);
        return;
      }
      case 'openLog':
        return openIfExists(msg.path, 'The log file does not exist yet. Run the task first to produce a log.');
      case 'openInput':
        return openIfExists(path.join(msg.directory, msg.file), `File not found: ${msg.file}`);
      case 'exportPng':
        return this.exportPng(msg.dataUrl, msg.suggestedName);
      case 'showTaskGraphPicker':
        return void vscode.commands.executeCommand('turboPilot.showTaskGraph');
    }
  }

  private async loadTaskGraph(requestId: number, tasks: string[], packages: string[]) {
    const ws = await this.tc.workspace.get();
    if (!ws || !this.panel) return;
    if (!tasks.length) {
      this.post({ type: 'taskGraphError', requestId, message: 'Select at least one task.' });
      return;
    }
    this.post({ type: 'taskGraphLoading', requestId });
    try {
      const dry = await this.tc.cli.dryRun(ws.root, ws.packageManager, tasks, taskGraphArgs(packages));
      this.post({ type: 'taskGraph', requestId, model: buildTaskGraphModel(dry, ws.root), tasks, packages });
    } catch (e) {
      this.tc.log.error(e);
      this.post({ type: 'taskGraphError', requestId, message: cleanError(e) });
    }
  }

  private async loadAffected() {
    const ws = await this.tc.workspace.get();
    if (!ws || !this.panel) return;
    const base = config('affectedBase', '').trim();
    const shownBase = base || 'main';
    this.post({ type: 'affectedLoading' });
    try {
      const data = await this.tc.cli.query(ws.root, ws.packageManager, affectedQuery(base || undefined));
      this.post({ type: 'affected', base: shownBase, packages: parseAffected(data) });
    } catch (e) {
      this.tc.log.error(e);
      this.post({ type: 'affectedError', base: shownBase, message: cleanError(e) });
    }
  }

  private async exportPng(dataUrl: string, suggestedName: string) {
    const ws = this.tc.workspace.current;
    const match = /^data:image\/png;base64,(.*)$/s.exec(dataUrl);
    if (!match) throw new Error('Could not export the graph image.');
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(path.join(ws?.root ?? '', suggestedName)),
      filters: { 'PNG image': ['png'] },
      saveLabel: 'Export Graph',
    });
    if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(match[1], 'base64'));
    this.post({ type: 'exported', path: target.fsPath });
    const open = await vscode.window.showInformationMessage(`Graph exported to ${path.basename(target.fsPath)}.`, 'Open');
    if (open) await vscode.commands.executeCommand('vscode.open', target);
  }
}

function cleanError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg
    .replace(/\x1b\[[0-9;]*m/g, '')
    .replace(/^turbo .*? failed \(exit [^)]*\):\s*/s, '')
    .trim();
}

async function openIfExists(file: string, missingMessage: string) {
  if (!fs.existsSync(file)) {
    void vscode.window.showInformationMessage(missingMessage);
    return;
  }
  await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true, viewColumn: vscode.ViewColumn.One });
}

/** Multi-select quick pick of turbo.json task names. */
async function pickTasks(ws: TurboWorkspace, preselect: string[] = []): Promise<string[] | undefined> {
  const items = ws.taskNames.map((n) => {
    const def = ws.turboJson.tasks?.[n] ?? ws.turboJson.pipeline?.[n];
    const deps = def?.dependsOn?.length ? `dependsOn: ${def.dependsOn.join(', ')}` : '';
    return { label: n, description: deps, picked: preselect.includes(n) };
  });
  if (!items.length) {
    void vscode.window.showWarningMessage('Turbo Pilot: turbo.json defines no tasks.');
    return undefined;
  }
  const picks = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: 'Select task(s) for the task graph' });
  return picks?.length ? picks.map((p) => p.label) : undefined;
}

async function pickPackageFilter(ws: TurboWorkspace): Promise<string[] | undefined> {
  const all = { label: '$(globe) All packages', description: '', name: '' };
  const items = [
    all,
    ...ws.packages.map((p) => ({ label: p.name, description: p.relativePath || '(root)', name: p.name })),
  ];
  const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Limit to a package (its dependencies are included)', matchOnDescription: true });
  if (!pick) return undefined;
  return pick.name ? [pick.name] : [];
}

export function register(tc: TurboPilot): void {
  const graph = new GraphPanelController(tc);
  const reg = (id: string, fn: (...args: any[]) => unknown) => tc.extension.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('turboPilot.showPackageGraph', async () => {
    if (await graph.open()) graph.post({ type: 'setMode', mode: 'packages' });
  });

  reg('turboPilot.focusPackageInGraph', async (arg?: unknown) => {
    const ws = await tc.workspace.require();
    if (!ws) return;
    let pkg = packageFromArg(ws, arg);
    if (!pkg) {
      const items = ws.packages.filter((p) => p.name !== ROOT_PACKAGE).map((p) => ({ label: p.name, description: p.relativePath, name: p.name }));
      const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Focus which package in the graph?', matchOnDescription: true });
      pkg = pick && ws.packages.find((p) => p.name === pick.name);
    }
    if (!pkg) return;
    if (await graph.open()) graph.post({ type: 'focus', name: pkg.name });
  });

  reg('turboPilot.showTaskGraph', async (arg?: unknown) => {
    const ws = await tc.workspace.require();
    if (!ws) return;
    const preselected = typeof arg === 'string' ? [arg] : [];
    const tasks = await pickTasks(ws, preselected);
    if (!tasks) return;
    const packages = await pickPackageFilter(ws);
    if (!packages) return;
    if (await graph.open()) graph.post({ type: 'showTasks', tasks, packages });
  });

  reg('turboPilot.showTaskGraphForTask', async (arg?: unknown) => {
    const ws = await tc.workspace.require();
    if (!ws) return;
    let tasks: string[] | undefined;
    let packages: string[] = [];
    const resolved = taskFromArg(ws, arg);
    if (resolved) {
      tasks = [resolved.task.taskName];
      packages = [resolved.pkg.name];
    } else if (typeof arg === 'string' && arg.trim()) {
      const s = arg.trim();
      const idx = s.lastIndexOf('#');
      if (idx > 0) {
        tasks = [s.slice(idx + 1)];
        packages = [s.slice(0, idx)];
      } else tasks = [s.replace(/^#/, '')];
    } else if (arg && typeof arg === 'object' && typeof (arg as any).taskName === 'string') {
      tasks = [(arg as any).taskName];
      if (typeof (arg as any).packageName === 'string') packages = [(arg as any).packageName];
    }
    if (!tasks) return vscode.commands.executeCommand('turboPilot.showTaskGraph');
    if (await graph.open()) graph.post({ type: 'showTasks', tasks, packages });
  });

  reg('turboPilot.showAffectedGraph', async () => {
    if (await graph.open()) graph.post({ type: 'showAffected' });
  });
}

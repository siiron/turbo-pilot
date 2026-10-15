import * as vscode from 'vscode';
import path from 'node:path';
import { TurboCli } from './turboCli';
import { findTurboRoots, loadWorkspace } from './workspaceLoader';
import { TurboWorkspace } from './types';
import { TaskRunService } from './taskRunService';

export const CONFIG_SECTION = 'turboConsole';

export function config<T>(key: string, fallback: T): T {
  return vscode.workspace.getConfiguration(CONFIG_SECTION).get<T>(key, fallback);
}

export class Logger implements vscode.Disposable {
  readonly channel = vscode.window.createOutputChannel('Turbo Console', { log: true });
  info(msg: string) {
    this.channel.info(msg);
  }
  warn(msg: string) {
    this.channel.warn(msg);
  }
  error(msg: string | unknown) {
    this.channel.error(msg instanceof Error ? msg.stack ?? msg.message : String(msg));
  }
  show() {
    this.channel.show(true);
  }
  dispose() {
    this.channel.dispose();
  }
}

/**
 * Discovers Turborepo roots in the open folders, keeps an "active" workspace model
 * up to date and notifies listeners on change.
 */
export class WorkspaceService implements vscode.Disposable {
  private roots: string[] = [];
  private activeRoot: string | undefined;
  private model: TurboWorkspace | undefined;
  private loading: Promise<TurboWorkspace | undefined> | undefined;
  private readonly emitter = new vscode.EventEmitter<TurboWorkspace | undefined>();
  private readonly disposables: vscode.Disposable[] = [this.emitter];
  private refreshTimer: NodeJS.Timeout | undefined;

  /** Fires after the workspace model was (re)loaded. */
  readonly onDidChange = this.emitter.event;

  constructor(
    private readonly memento: vscode.Memento,
    private readonly log: Logger,
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/{turbo.json,turbo.jsonc,package.json,pnpm-workspace.yaml}');
    const onFs = (uri: vscode.Uri) => {
      if (uri.fsPath.includes(`${path.sep}node_modules${path.sep}`)) return;
      if (config('autoRefresh', true)) this.scheduleRefresh();
    };
    watcher.onDidChange(onFs);
    watcher.onDidCreate(onFs);
    watcher.onDidDelete(onFs);
    this.disposables.push(
      watcher,
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.refresh(true)),
    );
  }

  get current(): TurboWorkspace | undefined {
    return this.model;
  }

  get allRoots(): readonly string[] {
    return this.roots;
  }

  /** Current model, loading it first if needed. */
  async get(): Promise<TurboWorkspace | undefined> {
    if (this.model) return this.model;
    return this.loading ?? this.refresh();
  }

  /** Like get(), but shows an error message and returns undefined if no workspace. */
  async require(): Promise<TurboWorkspace | undefined> {
    const ws = await this.get();
    if (!ws) vscode.window.showWarningMessage('Turbo Console: no Turborepo workspace (root turbo.json) found.');
    return ws;
  }

  scheduleRefresh(delay = 400) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), delay);
  }

  async refresh(rediscover = false): Promise<TurboWorkspace | undefined> {
    const run = async () => {
      try {
        if (rediscover || !this.roots.length) {
          const folders = vscode.workspace.workspaceFolders ?? [];
          const found: string[] = [];
          for (const f of folders) found.push(...(await findTurboRoots(f.uri.fsPath)));
          this.roots = [...new Set(found)];
          const remembered = this.memento.get<string>('turboConsole.activeRoot');
          this.activeRoot = this.roots.find((r) => r === this.activeRoot) ?? this.roots.find((r) => r === remembered) ?? this.roots[0];
        }
        this.model = this.activeRoot ? await loadWorkspace(this.activeRoot) : undefined;
        if (this.model) {
          this.log.info(`Loaded workspace ${this.model.root}: ${this.model.packages.length} packages, ${this.model.taskNames.length} turbo tasks (${this.model.packageManager})`);
        }
      } catch (e) {
        this.log.error(e);
        this.model = undefined;
      }
      await vscode.commands.executeCommand('setContext', 'turboConsole.hasWorkspace', !!this.model);
      await vscode.commands.executeCommand('setContext', 'turboConsole.multipleWorkspaces', this.roots.length > 1);
      this.emitter.fire(this.model);
      return this.model;
    };
    this.loading = run();
    try {
      return await this.loading;
    } finally {
      this.loading = undefined;
    }
  }

  async setActiveRoot(root: string) {
    this.activeRoot = root;
    await this.memento.update('turboConsole.activeRoot', root);
    await this.refresh();
  }

  dispose() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.disposables.forEach((d) => d.dispose());
  }
}

/** Shared services handed to every feature module. */
export interface TurboConsole {
  extension: vscode.ExtensionContext;
  log: Logger;
  workspace: WorkspaceService;
  cli: TurboCli;
  runs: TaskRunService;
}

export function createTurboConsole(extension: vscode.ExtensionContext): TurboConsole {
  const log = new Logger();
  const workspace = new WorkspaceService(extension.workspaceState, log);
  const cli = new TurboCli(
    () => config('turboPath', ''),
    (m) => log.info(m),
  );
  const tc = { extension, log, workspace, cli } as TurboConsole;
  tc.runs = new TaskRunService(tc);
  extension.subscriptions.push(log, workspace, tc.runs);
  return tc;
}

import * as vscode from 'vscode';
import path from 'node:path';
import { TurboCli } from './turboCli';
import { findTurboRoots, loadWorkspace } from './workspaceLoader';
import { TurboWorkspace } from './types';
import { TaskRunService } from './taskRunService';

export const CONFIG_SECTION = 'turboPilot';

export function config<T>(key: string, fallback: T): T {
  return vscode.workspace.getConfiguration(CONFIG_SECTION).get<T>(key, fallback);
}

export class Logger implements vscode.Disposable {
  readonly channel = vscode.window.createOutputChannel('Turbo Pilot', { log: true });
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
  private queued: Promise<TurboWorkspace | undefined> | undefined;
  private queuedRediscover = false;
  /** JSON of the last published model; unchanged reloads don't notify listeners. */
  private signature = '';
  private loaded = false;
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
      // No Turborepo here: only a new turbo.json can change that, so skip package.json churn.
      if (!this.roots.length && !/turbo\.jsonc?$/.test(uri.fsPath)) return;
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
    if (!ws) vscode.window.showWarningMessage('Turbo Pilot: no Turborepo workspace (root turbo.json) found.');
    return ws;
  }

  scheduleRefresh(delay = 400) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), delay);
  }

  /**
   * Reload the model. Loads never overlap: a call made while one is running queues a single
   * follow-up load (coalescing any further calls), so file-event bursts cannot pile up.
   * Listeners are only notified when the model actually changed, unless `rediscover` is set.
   */
  refresh(rediscover = false): Promise<TurboWorkspace | undefined> {
    this.queuedRediscover ||= rediscover;
    if (this.queued) return this.queued;
    const prev = this.loading ?? Promise.resolve(undefined);
    const next = prev
      .catch(() => undefined)
      .then(() => {
        this.queued = undefined;
        const force = this.queuedRediscover;
        this.queuedRediscover = false;
        return this.load(force);
      });
    this.queued = next;
    this.loading = next;
    void next.finally(() => {
      if (this.loading === next) this.loading = undefined;
    });
    return next;
  }

  private async load(rediscover: boolean): Promise<TurboWorkspace | undefined> {
    try {
      if (rediscover || !this.roots.length) {
        const folders = vscode.workspace.workspaceFolders ?? [];
        const found: string[] = [];
        for (const f of folders) found.push(...(await findTurboRoots(f.uri.fsPath)));
        this.roots = [...new Set(found)];
        const remembered = this.memento.get<string>('turboPilot.activeRoot');
        this.activeRoot = this.roots.find((r) => r === this.activeRoot) ?? this.roots.find((r) => r === remembered) ?? this.roots[0];
      }
      this.model = this.activeRoot ? await loadWorkspace(this.activeRoot) : undefined;
    } catch (e) {
      this.log.error(e);
      this.model = undefined;
    }
    const signature = this.model ? JSON.stringify(this.model) : '';
    if (!rediscover && this.loaded && signature === this.signature) return this.model;
    this.loaded = true;
    this.signature = signature;
    if (this.model) {
      this.log.info(`Loaded workspace ${this.model.root}: ${this.model.packages.length} packages, ${this.model.taskNames.length} turbo tasks (${this.model.packageManager})`);
    }
    await vscode.commands.executeCommand('setContext', 'turboPilot.hasWorkspace', !!this.model);
    await vscode.commands.executeCommand('setContext', 'turboPilot.multipleWorkspaces', this.roots.length > 1);
    this.emitter.fire(this.model);
    return this.model;
  }

  async setActiveRoot(root: string) {
    this.activeRoot = root;
    await this.memento.update('turboPilot.activeRoot', root);
    await this.refresh();
  }

  dispose() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.disposables.forEach((d) => d.dispose());
  }
}

/** Shared services handed to every feature module. */
export interface TurboPilot {
  extension: vscode.ExtensionContext;
  log: Logger;
  workspace: WorkspaceService;
  cli: TurboCli;
  runs: TaskRunService;
}

export function createTurboPilot(extension: vscode.ExtensionContext): TurboPilot {
  const log = new Logger();
  const workspace = new WorkspaceService(extension.workspaceState, log);
  const cli = new TurboCli(
    () => config('turboPath', ''),
    (m) => log.info(m),
  );
  const tc = { extension, log, workspace, cli } as TurboPilot;
  tc.runs = new TaskRunService(tc);
  extension.subscriptions.push(log, workspace, tc.runs);
  return tc;
}

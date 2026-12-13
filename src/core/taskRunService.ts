import * as vscode from 'vscode';
import { config } from './config';
import { toCommandLine } from './process';
import type { TurboCli } from './turboCli';
import type { TurboWorkspace } from './types';

interface TaskRunDeps {
  extension: Pick<vscode.ExtensionContext, 'workspaceState'>;
  log: { info(msg: string): void; error(msg: string | unknown): void };
  workspace: { get(): Promise<TurboWorkspace | undefined> };
  cli: Pick<TurboCli, 'resolve'>;
}

export type RunStatus = 'running' | 'succeeded' | 'failed' | 'stopped';

export interface RunRecord {
  id: string;
  /** Human label, e.g. "web#build" or "turbo run build --filter=web". */
  label: string;
  /** For turbo invocations: args after the turbo binary (e.g. ["run","build","--filter=web"]). */
  turboArgs?: string[];
  /** For non-turbo commands: full command + args. */
  command?: { command: string; args: string[] };
  cwd: string;
  /** Extra environment variables the run was started with (kept for reruns). */
  env?: Record<string, string>;
  startedAt: number;
  endedAt?: number;
  exitCode?: number;
  status: RunStatus;
}

export interface RunTurboOptions {
  /** Label shown in the terminal tab and recent tasks view. */
  label?: string;
  /** Override cwd (defaults to workspace root). */
  cwd?: string;
  /** Do not append turboPilot.extraRunArgs / --ui (for non-`run` subcommands). */
  raw?: boolean;
  /** Reveal the terminal (default: always). */
  reveal?: vscode.TaskRevealKind;
  env?: Record<string, string>;
}

const STORAGE_KEY = 'turboPilot.recentRuns';

/**
 * Runs turbo (or other) commands as VS Code tasks in the integrated terminal and
 * keeps a list of running + recent runs (used by the "Running & Recent Tasks" view).
 */
export class TaskRunService implements vscode.Disposable {
  private records: RunRecord[];
  private executions = new Map<string, vscode.TaskExecution>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];

  constructor(private readonly tc: TaskRunDeps) {
    this.records = (tc.extension.workspaceState.get<RunRecord[]>(STORAGE_KEY) ?? []).map((r) =>
      r.status === 'running' ? { ...r, status: 'stopped' as RunStatus } : r,
    );
    this.disposables.push(
      vscode.tasks.onDidEndTaskProcess((e) => {
        const id = (e.execution.task.definition as any).turboPilotRunId as string | undefined;
        if (!id) return;
        const rec = this.records.find((r) => r.id === id);
        if (rec && rec.status === 'running') {
          rec.exitCode = e.exitCode;
          rec.status = e.exitCode === 0 ? 'succeeded' : rec.status === 'running' && e.exitCode === undefined ? 'stopped' : 'failed';
          rec.endedAt = Date.now();
          this.executions.delete(id);
          this.persist();
        }
      }),
      vscode.tasks.onDidEndTask((e) => {
        const id = (e.execution.task.definition as any).turboPilotRunId as string | undefined;
        if (!id) return;
        const rec = this.records.find((r) => r.id === id);
        if (rec && rec.status === 'running') {
          rec.status = 'stopped';
          rec.endedAt = Date.now();
          this.executions.delete(id);
          this.persist();
        }
      }),
    );
  }

  get all(): readonly RunRecord[] {
    return this.records;
  }

  get running(): RunRecord[] {
    return this.records.filter((r) => r.status === 'running');
  }

  execution(id: string): vscode.TaskExecution | undefined {
    return this.executions.get(id);
  }

  /** Build the args for `turbo run` with the user's configured defaults appended. */
  withRunDefaults(args: string[]): string[] {
    const sep = args.indexOf('--');
    const out = sep >= 0 ? args.slice(0, sep) : [...args];
    const passThrough = sep >= 0 ? args.slice(sep) : [];
    if (out[0] === 'run' || out[0] === 'watch') {
      const extra = config<string[]>('extraRunArgs', []);
      out.push(...extra.filter((a) => !out.includes(a)));
      if (!out.some((a) => a.startsWith('--ui'))) out.push(`--ui=${config('uiMode', 'stream')}`);
    }
    return [...out, ...passThrough];
  }

  /** Run a turbo command (args after the binary, e.g. ["run","build","--filter=web"]). */
  async runTurbo(ws: TurboWorkspace, args: string[], opts: RunTurboOptions = {}): Promise<RunRecord> {
    const finalArgs = opts.raw ? args : this.withRunDefaults(args);
    const inv = this.tc.cli.resolve(ws.root, ws.packageManager);
    const label = opts.label ?? `turbo ${args.join(' ')}`;
    return this.start(
      {
        label,
        turboArgs: args,
        cwd: opts.cwd ?? ws.root,
        env: opts.env,
      },
      inv.command,
      [...inv.prefixArgs, ...finalArgs],
      opts,
    );
  }

  /** Run an arbitrary command (e.g. npx @turbo/codemod) as a tracked terminal task. */
  async runCommand(command: string, args: string[], cwd: string, opts: RunTurboOptions = {}): Promise<RunRecord> {
    return this.start({ label: opts.label ?? toCommandLine(command, args), command: { command, args }, cwd, env: opts.env }, command, args, opts);
  }

  /** Re-run a previous record with identical arguments. */
  async rerun(rec: RunRecord): Promise<RunRecord | undefined> {
    const ws = await this.tc.workspace.get();
    if (rec.turboArgs && ws) return this.runTurbo(ws, rec.turboArgs, { label: rec.label, cwd: rec.cwd, env: rec.env });
    if (rec.command) return this.runCommand(rec.command.command, rec.command.args, rec.cwd, { label: rec.label, env: rec.env });
    return undefined;
  }

  stop(id: string) {
    this.executions.get(id)?.terminate();
  }

  clearFinished() {
    this.records = this.records.filter((r) => r.status === 'running');
    this.persist();
  }

  /** Terminal for a running record (best effort: matched by task name). */
  showTerminal(id: string) {
    const rec = this.records.find((r) => r.id === id);
    const term = rec && vscode.window.terminals.find((t) => t.name.includes(rec.label));
    term?.show();
  }

  private async start(
    partial: Omit<RunRecord, 'id' | 'startedAt' | 'status'>,
    command: string,
    args: string[],
    opts: RunTurboOptions,
  ): Promise<RunRecord> {
    const rec: RunRecord = { ...partial, id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, startedAt: Date.now(), status: 'running' };
    const definition = { type: 'turbo', task: partial.turboArgs?.join(' ') ?? partial.label, turboPilotRunId: rec.id };
    const execution = new vscode.ShellExecution(
      { value: command, quoting: vscode.ShellQuoting.Strong },
      args.map((a) => ({ value: a, quoting: vscode.ShellQuoting.Strong })),
      { cwd: rec.cwd, env: { TURBO_NO_UPDATE_NOTIFIER: '1', ...opts.env } },
    );
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(rec.cwd)) ?? vscode.TaskScope.Workspace;
    const task = new vscode.Task(definition, folder, rec.label, 'turbo', execution, []);
    task.presentationOptions = {
      reveal: opts.reveal ?? vscode.TaskRevealKind.Always,
      panel: vscode.TaskPanelKind.Dedicated,
      clear: true,
      focus: false,
    };
    this.records.unshift(rec);
    this.trim();
    this.persist();
    this.tc.log.info(`Run: ${toCommandLine(command, args)} (cwd: ${rec.cwd})`);
    try {
      const exec = await vscode.tasks.executeTask(task);
      this.executions.set(rec.id, exec);
    } catch (e) {
      rec.status = 'failed';
      rec.endedAt = Date.now();
      this.tc.log.error(e);
      vscode.window.showErrorMessage(`Turbo Pilot: failed to start "${rec.label}": ${e}`);
      this.persist();
    }
    return rec;
  }

  private trim() {
    const limit = config('recentTasksLimit', 15);
    const finished = this.records.filter((r) => r.status !== 'running');
    if (finished.length > limit) {
      const drop = new Set(finished.slice(limit).map((r) => r.id));
      this.records = this.records.filter((r) => !drop.has(r.id));
    }
  }

  private persist() {
    void this.tc.extension.workspaceState.update(STORAGE_KEY, this.records);
    this.emitter.fire();
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}

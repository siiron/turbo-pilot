import * as vscode from 'vscode';
import type { TurboPilot } from '../../core/context';
import { TurboWorkspace } from '../../core/types';
import type { TurboInvocation } from '../../core/turboCli';
import { getPackageTasks } from '../../core/workspaceLoader';
import { taskDefinitionArgs } from './runArgs';
import { withDefaultsBeforePassThrough } from './runner';

export interface TurboTaskDefinition extends vscode.TaskDefinition {
  type: 'turbo';
  task: string;
  filter?: string | string[];
  args?: string[];
  cwd?: string;
}

/** Provides `turbo` tasks (Tasks: Run Task) and resolves `{ "type": "turbo" }` entries in tasks.json. */
export class TurboTaskProvider implements vscode.TaskProvider {
  constructor(private readonly tc: TurboPilot) {}

  async provideTasks(): Promise<vscode.Task[]> {
    const ws = await this.tc.workspace.get();
    if (!ws) return [];
    const tasks: vscode.Task[] = [];
    // Resolve the turbo binary once, not per task (it stats the filesystem).
    const inv = this.tc.cli.resolve(ws.root, ws.packageManager);
    for (const name of ws.taskNames) {
      tasks.push(this.create(ws, { type: 'turbo', task: name }, name, `turbo run ${name}`, undefined, inv));
    }
    for (const pkg of ws.packages) {
      if (pkg.isRoot) continue;
      for (const t of getPackageTasks(ws, pkg)) {
        if (!t.inTurboJson || !t.command) continue;
        tasks.push(this.create(ws, { type: 'turbo', task: t.taskName, filter: pkg.name }, t.taskId, `turbo run ${t.taskName} --filter=${pkg.name}`, undefined, inv));
      }
    }
    return tasks;
  }

  async resolveTask(task: vscode.Task): Promise<vscode.Task | undefined> {
    const def = task.definition as TurboTaskDefinition;
    if (!def.task || (def as any).turboPilotRunId) return undefined;
    const ws = await this.tc.workspace.get();
    if (!ws) return undefined;
    const resolved = this.create(ws, def, task.name, undefined, task.scope);
    resolved.group = task.group ?? resolved.group;
    resolved.presentationOptions = task.presentationOptions;
    resolved.problemMatchers = task.problemMatchers;
    resolved.isBackground = task.isBackground;
    return resolved;
  }

  private create(
    ws: TurboWorkspace,
    def: TurboTaskDefinition,
    name: string,
    detail?: string,
    scope?: vscode.Task['scope'],
    rootInv?: TurboInvocation,
  ): vscode.Task {
    const cwd = def.cwd || ws.root;
    const inv = rootInv && cwd === ws.root ? rootInv : this.tc.cli.resolve(cwd, ws.packageManager);
    const args = withDefaultsBeforePassThrough(this.tc, taskDefinitionArgs(def));
    const execution = new vscode.ShellExecution(
      { value: inv.command, quoting: vscode.ShellQuoting.Strong },
      [...inv.prefixArgs, ...args].map((a) => ({ value: a, quoting: vscode.ShellQuoting.Strong })),
      { cwd, env: { TURBO_NO_UPDATE_NOTIFIER: '1' } },
    );
    const folder = scope ?? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(cwd)) ?? vscode.TaskScope.Workspace;
    const task = new vscode.Task(def, folder, name, 'turbo', execution, []);
    task.detail = detail ?? `turbo ${args.join(' ')}`;
    const persistent = (ws.turboJson.tasks ?? ws.turboJson.pipeline ?? {})[def.task]?.persistent;
    task.isBackground = !!persistent;
    if (/^build\b/.test(def.task)) task.group = vscode.TaskGroup.Build;
    else if (/^test\b/.test(def.task)) task.group = vscode.TaskGroup.Test;
    return task;
  }
}

import * as vscode from 'vscode';
import path from 'node:path';
import { config, TurboConsole } from '../../core/context';
import type { RunRecord } from '../../core/taskRunService';
import { PackageTask, TurboPackage, TurboWorkspace } from '../../core/types';
import { displayCommand, packageTaskInvocation, TaskInvocation, turboDisplayPrefix } from './runArgs';

/** Env for affected runs, from the `turboConsole.affectedBase` setting. */
export function affectedEnv(base = config('affectedBase', '')): Record<string, string> | undefined {
  return base.trim() ? { TURBO_SCM_BASE: base.trim() } : undefined;
}

/** Prefix shown to users / copied to the clipboard (e.g. `npx turbo`). */
export function turboPrefix(tc: TurboConsole, ws: TurboWorkspace): string[] {
  const inv = tc.cli.resolve(ws.root, ws.packageManager);
  const local = inv.command.includes(`${path.sep}node_modules${path.sep}`);
  if (local || inv.prefixArgs.length) return turboDisplayPrefix(ws.packageManager, true);
  return [inv.command === 'turbo' ? 'turbo' : inv.command];
}

/** Command line string a user could paste into a terminal at the repo root. */
export function displayTurboCommand(tc: TurboConsole, ws: TurboWorkspace, args: string[], env?: Record<string, string>): string {
  const envPrefix = env ? Object.entries(env).map(([k, v]) => `${k}=${v} `).join('') : '';
  return envPrefix + displayCommand([...turboPrefix(tc, ws), ...args]);
}

export function invocationFor(ws: TurboWorkspace, pkg: TurboPackage, task: PackageTask, mode: { dependents?: boolean } = {}): TaskInvocation {
  return packageTaskInvocation(pkg, task, ws.packageManager, mode);
}

export function displayInvocation(tc: TurboConsole, ws: TurboWorkspace, inv: TaskInvocation): string {
  if (inv.kind === 'turbo') return displayTurboCommand(tc, ws, inv.args);
  const rel = path.relative(ws.root, inv.cwd).split(path.sep).join('/');
  return `${rel ? `cd ${displayCommand([rel])} && ` : ''}${displayCommand([inv.command, ...inv.args])}`;
}

/** Run a single package task (via turbo when defined in turbo.json, else as a package script). */
export async function runPackageTask(
  tc: TurboConsole,
  ws: TurboWorkspace,
  pkg: TurboPackage,
  task: PackageTask,
  mode: { dependents?: boolean } = {},
): Promise<RunRecord> {
  const inv = invocationFor(ws, pkg, task, mode);
  const label = mode.dependents ? `${task.taskId} + dependents` : task.taskId;
  if (inv.kind === 'turbo') return tc.runs.runTurbo(ws, inv.args, { label });
  if (!task.command) {
    void vscode.window.showWarningMessage(`"${task.taskName}" has no script in ${pkg.name}/package.json.`);
  }
  return tc.runs.runCommand(inv.command, inv.args, inv.cwd, { label });
}

/**
 * Apply the run defaults (extraRunArgs, --ui) *before* any `--` pass-through separator, so they
 * are not forwarded to the task scripts.
 */
export function withDefaultsBeforePassThrough(tc: TurboConsole, args: string[]): string[] {
  const idx = args.indexOf('--');
  if (idx < 0) return tc.runs.withRunDefaults(args);
  return [...tc.runs.withRunDefaults(args.slice(0, idx)), ...args.slice(idx)];
}

/** `turbo run|watch …` with a readable label (defaults applied before `--`). */
export function runTurboTasks(
  tc: TurboConsole,
  ws: TurboWorkspace,
  args: string[],
  label: string,
  env?: Record<string, string>,
): Promise<RunRecord> {
  return tc.runs.runTurbo(ws, withDefaultsBeforePassThrough(tc, args), { label, env, raw: true });
}

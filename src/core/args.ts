import * as vscode from 'vscode';
import path from 'node:path';
import { getPackageTasks } from './workspaceLoader';
import { PackageTask, ROOT_PACKAGE, TurboPackage, TurboWorkspace } from './types';

/**
 * Shared contract for command arguments.
 *
 * Tree items in the Packages view are `PackageNode` / `TaskNode`. Commands may also be
 * invoked with a package name string, a "pkg#task" string, a vscode.Uri (explorer context
 * menu), or nothing (then the user is prompted). Use the resolvers below in every command.
 */
export interface PackageNode {
  kind: 'package';
  pkg: TurboPackage;
}
export interface TaskNode {
  kind: 'task';
  pkg: TurboPackage;
  task: PackageTask;
}
export type TurboNode = PackageNode | TaskNode;

export function packageFromArg(ws: TurboWorkspace, arg: unknown): TurboPackage | undefined {
  if (!arg) return undefined;
  if (typeof arg === 'string') {
    const name = arg.includes('#') && !arg.startsWith('#') ? arg.slice(0, arg.lastIndexOf('#')) : arg;
    return ws.packages.find((p) => p.name === name);
  }
  if (arg instanceof vscode.Uri) {
    const fsPath = arg.fsPath;
    return [...ws.packages]
      .sort((a, b) => b.absPath.length - a.absPath.length)
      .find((p) => fsPath === p.absPath || fsPath.startsWith(p.absPath + path.sep));
  }
  const a = arg as any;
  if (a.pkg?.name) return ws.packages.find((p) => p.name === a.pkg.name) ?? a.pkg;
  if (typeof a.packageName === 'string') return ws.packages.find((p) => p.name === a.packageName);
  if (typeof a.name === 'string') return ws.packages.find((p) => p.name === a.name);
  return undefined;
}

export function taskFromArg(ws: TurboWorkspace, arg: unknown): { pkg: TurboPackage; task: PackageTask } | undefined {
  if (!arg) return undefined;
  if (typeof arg === 'string' && arg.includes('#')) {
    const idx = arg.lastIndexOf('#');
    const pkg = ws.packages.find((p) => p.name === arg.slice(0, idx));
    const task = pkg && getPackageTasks(ws, pkg).find((t) => t.taskName === arg.slice(idx + 1));
    return pkg && task ? { pkg, task } : undefined;
  }
  const a = arg as any;
  if (a.kind === 'task' && a.task && a.pkg) return { pkg: packageFromArg(ws, a) ?? a.pkg, task: a.task };
  if (a.taskName && a.packageName) {
    const pkg = ws.packages.find((p) => p.name === a.packageName);
    const task = pkg && getPackageTasks(ws, pkg).find((t) => t.taskName === a.taskName);
    return pkg && task ? { pkg, task } : undefined;
  }
  return undefined;
}

/** Quick pick a package (optionally including the root "//"). */
export async function pickPackage(ws: TurboWorkspace, opts: { placeHolder?: string; includeRoot?: boolean } = {}): Promise<TurboPackage | undefined> {
  const items = ws.packages
    .filter((p) => opts.includeRoot || p.name !== ROOT_PACKAGE)
    .map((p) => ({ label: p.name, description: p.relativePath || '(root)', pkg: p }));
  const pick = await vscode.window.showQuickPick(items, { placeHolder: opts.placeHolder ?? 'Select a package', matchOnDescription: true });
  return pick?.pkg;
}

/** Quick pick a turbo.json task name (plus any script names when `includeScripts`). */
export async function pickTaskName(ws: TurboWorkspace, opts: { placeHolder?: string; includeScripts?: boolean; canPickMany?: false } = {}): Promise<string | undefined> {
  const names = new Set(ws.taskNames);
  if (opts.includeScripts) ws.packages.forEach((p) => Object.keys(p.scripts).forEach((s) => names.add(s)));
  const items = [...names].sort().map((n) => ({
    label: n,
    description: ws.taskNames.includes(n) ? 'turbo.json' : 'script only',
  }));
  const pick = await vscode.window.showQuickPick(items, { placeHolder: opts.placeHolder ?? 'Select a task' });
  return pick?.label;
}

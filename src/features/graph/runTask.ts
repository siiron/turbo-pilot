import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import { getPackageTasks } from '../../core/workspaceLoader';
import { TurboWorkspace } from '../../core/types';

/**
 * Run `pkg#task`: through `turbo run <task> --filter=<pkg>` when turbo.json defines the task,
 * otherwise as a plain package-manager script in the package directory (turbo would refuse it).
 */
export async function runPackageTask(tc: TurboConsole, ws: TurboWorkspace, pkgName: string, taskName: string): Promise<void> {
  const pkg = ws.packages.find((p) => p.name === pkgName);
  if (!pkg) {
    void vscode.window.showWarningMessage(`Turbo Console: package "${pkgName}" not found.`);
    return;
  }
  const task = getPackageTasks(ws, pkg).find((t) => t.taskName === taskName);
  const label = `${pkgName}#${taskName}`;
  if (!task || task.inTurboJson) {
    await tc.runs.runTurbo(ws, ['run', taskName, `--filter=${pkgName}`], { label });
  } else {
    await tc.runs.runCommand(ws.packageManager === 'bun' ? 'bun' : ws.packageManager, ['run', taskName], pkg.absPath, { label });
  }
}

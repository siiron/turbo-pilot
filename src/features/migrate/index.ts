import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import { MigrateService } from './service';
import { runSingleCodemod } from './singleCodemod';
import { registerUpdateCheck } from './updateCheck';
import { MigrateWizard } from './wizard';

/**
 * Migrate / upgrade feature: step-by-step wizard around @turbo/codemod
 * (overview -> codemod plan -> sandbox dry run with diffs -> apply + install -> summary),
 * "Run Single Codemod…", and a once-per-session "new turbo available" / legacy-config nudge.
 */
export function register(tc: TurboConsole): void {
  const svc = new MigrateService(tc);

  const openWizard = async (target?: unknown) => {
    const ws = await tc.workspace.require();
    if (!ws) return;
    await MigrateWizard.open(svc, ws, { target: typeof target === 'string' ? target : undefined });
  };

  tc.extension.subscriptions.push(
    svc,
    vscode.commands.registerCommand('turboConsole.migrate', (target?: unknown) => openWizard(target)),
    vscode.commands.registerCommand('turboConsole.runCodemod', (name?: unknown) => runSingleCodemod(svc, typeof name === 'string' ? name : undefined)),
    registerUpdateCheck(svc, (target) => void openWizard(target)),
  );
}

import * as vscode from 'vscode';
import { createTurboPilot, TurboPilot } from './core/context';
import { killAllProcesses } from './core/process';
import * as taskRunner from './features/taskRunner';
import * as migrate from './features/migrate';
import * as generate from './features/generate';
import * as graph from './features/graph';
import * as details from './features/details';
import * as cache from './features/cache';
import * as commands from './features/commands';
import * as language from './features/language';
import * as ai from './features/ai';

let instance: TurboPilot | undefined;

export async function activate(context: vscode.ExtensionContext) {
  const tc = createTurboPilot(context);
  instance = tc;

  context.subscriptions.push(
    vscode.commands.registerCommand('turboPilot.refresh', async () => {
      tc.cli.clearCache();
      await tc.workspace.refresh(true);
    }),
    vscode.commands.registerCommand('turboPilot.showOutput', () => tc.log.show()),
    vscode.commands.registerCommand('turboPilot.selectWorkspace', async () => {
      await tc.workspace.get();
      const roots = tc.workspace.allRoots;
      if (!roots.length) return vscode.window.showWarningMessage('No Turborepo workspaces found.');
      const pick = await vscode.window.showQuickPick(
        roots.map((r) => ({ label: vscode.workspace.asRelativePath(r, true) || r, description: r === tc.workspace.current?.root ? 'active' : '', root: r })),
        { placeHolder: 'Select the active Turborepo workspace' },
      );
      if (pick) await tc.workspace.setActiveRoot(pick.root);
    }),
    vscode.commands.registerCommand('turboPilot.openTurboJson', async () => {
      const ws = await tc.workspace.require();
      if (ws) await vscode.window.showTextDocument(vscode.Uri.file(ws.turboJsonPath));
    }),
  );

  for (const feature of [taskRunner, migrate, generate, graph, details, cache, commands, language, ai]) {
    try {
      feature.register(tc);
    } catch (e) {
      tc.log.error(e);
    }
  }

  await tc.workspace.refresh(true);
  return tc;
}

export function deactivate() {
  instance = undefined;
  killAllProcesses();
}

import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import { stripAnsi } from '../../core/process';
import { showReadonlyDocument, registerReadonlyDocs } from '../cache/readonlyDocs';
import { CommonCommandsProvider } from './commonCommandsTree';
import { HelpProvider, EXTENSION_ID } from './helpTree';
import { prune } from './prune';
import { daemonAction, daemonStatus } from './daemonCommands';
import { runCustomCommand } from './customCommand';

export function register(tc: TurboConsole): void {
  const ctx = tc.extension;
  registerReadonlyDocs(ctx);

  const common = new CommonCommandsProvider(tc);
  const help = new HelpProvider(tc);
  ctx.subscriptions.push(
    common,
    help,
    vscode.window.createTreeView('turboConsole.commonCommands', { treeDataProvider: common }),
    vscode.window.createTreeView('turboConsole.help', { treeDataProvider: help }),
    tc.workspace.onDidChange(() => {
      common.refresh();
      help.refresh();
    }),
  );

  ctx.subscriptions.push(
    vscode.commands.registerCommand('turboConsole.prune', (arg?: unknown) => prune(tc, arg)),

    vscode.commands.registerCommand('turboConsole.info', async () => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const res = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Running turbo info…' }, () =>
        tc.cli.exec(ws.root, ws.packageManager, ['info'], { timeoutMs: 60_000 }),
      );
      const text = stripAnsi(`${res.stdout}${res.stderr && res.code !== 0 ? `\n${res.stderr}` : ''}`).replace(/\r\n/g, '\n').trim();
      if (!text) {
        void vscode.window.showErrorMessage(`turbo info produced no output (exit ${res.code}).`, 'Show Output').then((c) => c && tc.log.show());
        return;
      }
      const header = `# turbo info — ${ws.root}\n# ${new Date().toLocaleString()}\n\n`;
      await showReadonlyDocument('turbo info', header + text + '\n', { key: ws.root, language: 'plaintext', preview: false });
    }),

    vscode.commands.registerCommand('turboConsole.daemonStatus', () => daemonStatus(tc)),
    vscode.commands.registerCommand('turboConsole.daemonRestart', () => daemonAction(tc, 'restart')),
    vscode.commands.registerCommand('turboConsole.daemonStop', () => daemonAction(tc, 'stop')),
    vscode.commands.registerCommand('turboConsole.daemonClean', () => daemonAction(tc, 'clean')),

    vscode.commands.registerCommand('turboConsole.devtools', async () => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      await tc.runs.runTurbo(ws, ['devtools'], { raw: true, label: 'turbo devtools' });
      void vscode.window.showInformationMessage('Turbo Devtools is starting in a terminal and will open in your browser. Stop the terminal task to close it.');
    }),

    vscode.commands.registerCommand('turboConsole.runCustomCommand', (initial?: unknown) => runCustomCommand(tc, typeof initial === 'string' ? initial : undefined)),

    // Internal (not contributed): used by the Help view.
    vscode.commands.registerCommand('turboConsole.help.reportIssue', async () => {
      try {
        await vscode.commands.executeCommand('workbench.action.openIssueReporter', { extensionId: EXTENSION_ID });
      } catch {
        await vscode.commands.executeCommand('workbench.action.openIssueReporter');
      }
    }),
  );
}

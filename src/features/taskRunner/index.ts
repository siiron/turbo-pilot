import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import { TurboCodeLensProvider } from './codeLens';
import { registerCommands } from './commands';
import { PackagesTreeProvider } from './packagesTree';
import { createRunsStatusBar, RunsTreeProvider } from './runsTree';
import { TurboTaskProvider } from './taskProvider';

/**
 * Task runner: Packages view, Running & Recent Tasks view, run commands, Run Options webview,
 * `turbo` TaskProvider, package.json / turbo.json CodeLens and the running-tasks status bar item.
 */
export function register(tc: TurboConsole): void {
  const subs = tc.extension.subscriptions;

  const packages = new PackagesTreeProvider(tc);
  const packagesView = vscode.window.createTreeView('turboConsole.packages', {
    treeDataProvider: packages,
    showCollapseAll: true,
  });
  const updatePackagesMessage = () => {
    const ws = tc.workspace.current;
    packagesView.message = ws && ws.packages.length <= 1 ? 'No workspace packages found. Check the "workspaces" field in package.json (or pnpm-workspace.yaml).' : undefined;
  };
  updatePackagesMessage();

  const runs = new RunsTreeProvider(tc);
  const runsView = vscode.window.createTreeView('turboConsole.tasks', { treeDataProvider: runs });
  runs.view = runsView;
  runs.refresh();

  const codeLens = new TurboCodeLensProvider(tc);

  subs.push(
    packages,
    packagesView,
    runs,
    runsView,
    codeLens,
    tc.workspace.onDidChange(updatePackagesMessage),
    vscode.languages.registerCodeLensProvider([{ scheme: 'file', pattern: '**/package.json' }, { scheme: 'file', pattern: '**/turbo.{json,jsonc}' }], codeLens),
    vscode.tasks.registerTaskProvider('turbo', new TurboTaskProvider(tc)),
    createRunsStatusBar(tc),
    ...registerCommands(tc, packages),
  );
}

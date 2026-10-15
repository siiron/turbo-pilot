import * as vscode from 'vscode';
import path from 'node:path';
import { config, TurboConsole } from '../../core/context';
import { ROOT_PACKAGE } from '../../core/types';
import { getPackageTasks } from '../../core/workspaceLoader';
import { findScriptKeys, findTurboTaskKeys } from './jsonLocator';

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase() : path.normalize(a) === path.normalize(b);

/**
 * CodeLens above package.json scripts ("▶ Run (turbo)" · "Run with options…") and root
 * turbo.json task keys ("▶ Run in all packages" · "Run with options…" · "Task graph").
 */
export class TurboCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];

  constructor(private readonly tc: TurboConsole) {
    this.disposables.push(
      tc.workspace.onDidChange(() => this.emitter.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('turboConsole.enableCodeLens')) this.emitter.fire();
      }),
    );
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!config('enableCodeLens', true)) return [];
    const ws = this.tc.workspace.current;
    if (!ws) return [];
    const file = doc.uri.fsPath;
    const base = path.basename(file);

    if (base === 'package.json') {
      const pkg = ws.packages.find((p) => samePath(p.packageJsonPath, file));
      if (!pkg) return [];
      const tasks = new Map(getPackageTasks(ws, pkg).map((t) => [t.taskName, t]));
      const lenses: vscode.CodeLens[] = [];
      for (const key of findScriptKeys(doc.getText())) {
        const task = tasks.get(key.name);
        if (!task) continue;
        const range = new vscode.Range(doc.positionAt(key.offset), doc.positionAt(key.offset + key.length));
        const id = `${pkg.name}#${key.name}`;
        if (task.inTurboJson) {
          lenses.push(
            new vscode.CodeLens(range, {
              title: '$(play) Run (turbo)',
              tooltip: pkg.isRoot ? `turbo run ${id}` : `turbo run ${key.name} --filter=${pkg.name}`,
              command: 'turboConsole.runPackageTask',
              arguments: [id],
            }),
            new vscode.CodeLens(range, {
              title: 'Run with options…',
              tooltip: 'Open the Run Options form for this task',
              command: 'turboConsole.runPackageTaskWithOptions',
              arguments: [id],
            }),
          );
          if (!pkg.isRoot) {
            lenses.push(new vscode.CodeLens(range, { title: 'Task graph', tooltip: `Show the task graph for ${id}`, command: 'turboConsole.showTaskGraphForTask', arguments: [id] }));
          }
        } else {
          lenses.push(
            new vscode.CodeLens(range, {
              title: '$(play) Run script',
              tooltip: `Not defined in turbo.json — runs "${ws.packageManager} run ${key.name}" in ${pkg.relativePath || 'the workspace root'}`,
              command: 'turboConsole.runPackageTask',
              arguments: [id],
            }),
          );
        }
      }
      return lenses;
    }

    if (samePath(file, ws.turboJsonPath)) {
      const lenses: vscode.CodeLens[] = [];
      for (const key of findTurboTaskKeys(doc.getText())) {
        const range = new vscode.Range(doc.positionAt(key.offset), doc.positionAt(key.offset + key.length));
        if (key.name.includes('#')) {
          const isRoot = key.name.startsWith(`${ROOT_PACKAGE}#`);
          lenses.push(new vscode.CodeLens(range, { title: '$(play) Run', tooltip: `turbo run ${key.name}`, command: 'turboConsole.runPackageTask', arguments: [key.name] }));
          lenses.push(new vscode.CodeLens(range, { title: 'Run with options…', command: 'turboConsole.runTaskWithOptions', arguments: [key.name] }));
          if (!isRoot) lenses.push(new vscode.CodeLens(range, { title: 'Task graph', command: 'turboConsole.showTaskGraphForTask', arguments: [key.name] }));
        } else {
          const count = ws.packages.filter((p) => !p.isRoot && key.name in p.scripts).length;
          lenses.push(
            new vscode.CodeLens(range, {
              title: `$(run-all) Run in all packages (${count})`,
              tooltip: `turbo run ${key.name}`,
              command: 'turboConsole.runTaskInAllPackages',
              arguments: [key.name],
            }),
            new vscode.CodeLens(range, { title: 'Run with options…', command: 'turboConsole.runTaskWithOptions', arguments: [key.name] }),
            new vscode.CodeLens(range, { title: 'Task graph', tooltip: `Show the task graph for "${key.name}"`, command: 'turboConsole.showTaskGraphForTask', arguments: [key.name] }),
          );
        }
      }
      return lenses;
    }
    return [];
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}

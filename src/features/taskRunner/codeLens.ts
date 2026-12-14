import path from 'node:path';
import * as vscode from 'vscode';
import { config, type TurboPilot } from '../../core/context';
import type { TurboWorkspace } from '../../core/types';
import { getPackageTasks } from '../../core/workspaceLoader';
import { findScriptKeys, findTurboTaskKeys } from './jsonLocator';
import { type LensCommandSpec, packageScriptLensCommands, turboTaskLensCommands } from './viewPresentation';

const samePath = (a: string, b: string) =>
  process.platform === 'win32' ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase() : path.normalize(a) === path.normalize(b);

function toLenses(range: vscode.Range, specs: LensCommandSpec[]): vscode.CodeLens[] {
  return specs.map((spec) => new vscode.CodeLens(range, spec));
}

function keyRange(doc: vscode.TextDocument, offset: number, length: number): vscode.Range {
  return new vscode.Range(doc.positionAt(offset), doc.positionAt(offset + length));
}

function packageJsonLenses(doc: vscode.TextDocument, ws: TurboWorkspace): vscode.CodeLens[] {
  const pkg = ws.packages.find((p) => samePath(p.packageJsonPath, doc.uri.fsPath));
  if (!pkg) return [];
  const tasks = new Map(getPackageTasks(ws, pkg).map((t) => [t.taskName, t]));
  const lenses: vscode.CodeLens[] = [];
  for (const key of findScriptKeys(doc.getText())) {
    const task = tasks.get(key.name);
    if (!task) continue;
    lenses.push(...toLenses(keyRange(doc, key.offset, key.length), packageScriptLensCommands(ws, pkg, key.name, task)));
  }
  return lenses;
}

function turboJsonLenses(doc: vscode.TextDocument, ws: TurboWorkspace): vscode.CodeLens[] {
  const lenses: vscode.CodeLens[] = [];
  for (const key of findTurboTaskKeys(doc.getText())) {
    lenses.push(...toLenses(keyRange(doc, key.offset, key.length), turboTaskLensCommands(ws, key.name)));
  }
  return lenses;
}

/**
 * CodeLens above package.json scripts ("▶ Run (turbo)" · "Run with options…") and root
 * turbo.json task keys ("▶ Run in all packages" · "Run with options…" · "Task graph").
 */
export class TurboCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [this.emitter];

  constructor(private readonly tc: TurboPilot) {
    this.disposables.push(
      tc.workspace.onDidChange(() => this.emitter.fire()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('turboPilot.enableCodeLens')) this.emitter.fire();
      }),
    );
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!config('enableCodeLens', true)) return [];
    const ws = this.tc.workspace.current;
    if (!ws) return [];
    const file = doc.uri.fsPath;
    if (path.basename(file) === 'package.json') return packageJsonLenses(doc, ws);
    if (samePath(file, ws.turboJsonPath)) return turboJsonLenses(doc, ws);
    return [];
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
  }
}

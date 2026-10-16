import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { packageFromArg, pickPackage } from '../../core/args';
import { findPackageForPath, readJsonc } from '../../core/workspaceLoader';
import { TurboPackage, TurboWorkspace } from '../../core/types';
import { TurboWebviewPanel } from '../../core/webviewPanel';
import type { DryRunJson } from '../../core/turboCli';
import { GraphTask, taskFromDryRun } from '../graph/model';
import { runPackageTask } from '../graph/runTask';
import { buildPackageDetails, PackageDetailsModel } from './model';
import type { DetailsHostMessage, DetailsWebviewMessage } from './protocol';

type Panel = TurboWebviewPanel<DetailsWebviewMessage, DetailsHostMessage>;

export function buildModelFor(ws: TurboWorkspace, pkg: TurboPackage): PackageDetailsModel {
  const packageJson = readJsonc(pkg.packageJsonPath) ?? {};
  let pkgTurbo: { path: string; text: string } | undefined;
  if (pkg.turboJsonPath) {
    try {
      pkgTurbo = { path: pkg.turboJsonPath, text: fs.readFileSync(pkg.turboJsonPath, 'utf8') };
    } catch {
      /* ignore unreadable package turbo.json */
    }
  }
  return buildPackageDetails(ws, pkg, packageJson, pkgTurbo);
}

function errorText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  return msg.replace(/\x1b\[[0-9;]*m/g, '').replace(/^turbo .*? failed \(exit [^)]*\):\s*/s, '').trim();
}

class PackageDetailsPanel {
  private model: PackageDetailsModel | undefined;

  constructor(
    private readonly tc: TurboPilot,
    private readonly panel: Panel,
    private readonly name: string,
  ) {
    // Hidden (non-retained) panels rebuild via onReady when shown again; skip their disk reads now.
    const sub = tc.workspace.onDidChange((ws) => {
      if (panel.visible) this.update(ws);
    });
    panel.onDispose(() => sub.dispose());
    panel.onReady(() => this.update(tc.workspace.current));
    panel.onMessage((msg) => this.handle(msg));
  }

  private update(ws: TurboWorkspace | undefined) {
    const pkg = ws?.packages.find((p) => p.name === this.name);
    if (!ws || !pkg) {
      this.model = undefined;
      this.panel.post({ type: 'model', model: null, missing: ws ? `Package "${this.name}" no longer exists in this workspace.` : 'No Turborepo workspace is loaded.' });
      return;
    }
    try {
      this.model = buildModelFor(ws, pkg);
      this.panel.title = `${pkg.name === '//' ? 'Workspace root' : pkg.name}`;
      this.panel.post({ type: 'model', model: this.model });
    } catch (e) {
      this.tc.log.error(e);
      this.panel.post({ type: 'model', model: null, missing: `Could not load package details: ${errorText(e)}` });
    }
  }

  private async handle(msg: DetailsWebviewMessage) {
    const ws = this.tc.workspace.current ?? (await this.tc.workspace.get());
    switch (msg.type) {
      case 'run':
        if (ws) await runPackageTask(this.tc, ws, this.name, msg.task);
        return;
      case 'loadCache':
        if (ws) await this.loadCache(ws);
        return;
      case 'revealFolder': {
        const pkg = ws?.packages.find((p) => p.name === this.name);
        if (pkg) await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(pkg.absPath));
        return;
      }
      case 'openRelative':
        return openIfExists(path.resolve(msg.directory, msg.file));
      case 'openLog':
        return openIfExists(msg.path, 'The log file does not exist yet. Run the task to produce a log.');
      case 'refresh':
        await this.tc.workspace.refresh();
        return;
    }
  }

  private async loadCache(ws: TurboWorkspace) {
    const model = this.model;
    if (!model) return;
    const tasks = model.tasks.filter((t) => t.inTurboJson).map((t) => t.name);
    if (!tasks.length) {
      this.panel.post({ type: 'cacheError', message: 'No task of this package is defined in turbo.json, so turbo has no cache information for it.' });
      return;
    }
    this.panel.post({ type: 'cacheLoading' });
    const filter = [`--filter=${model.name}`];
    const collect = (dry: DryRunJson, into: Record<string, GraphTask>) => {
      for (const t of dry.tasks ?? []) if (t.package === model.name) into[t.task] = taskFromDryRun(t, ws.root);
    };
    const result: Record<string, GraphTask> = {};
    let version: string | undefined;
    try {
      const dry = await this.tc.cli.dryRun(ws.root, ws.packageManager, tasks, filter);
      version = dry.turboVersion;
      collect(dry, result);
    } catch (e) {
      // One bad task fails the whole run: retry task by task to salvage what we can.
      const errors: string[] = [];
      for (const task of tasks) {
        try {
          const dry = await this.tc.cli.dryRun(ws.root, ws.packageManager, [task], filter);
          version = dry.turboVersion;
          collect(dry, result);
        } catch (inner) {
          errors.push(`${task}: ${errorText(inner)}`);
        }
      }
      if (!Object.keys(result).length) {
        this.tc.log.error(e);
        this.panel.post({ type: 'cacheError', message: errors.join('\n\n') || errorText(e) });
        return;
      }
    }
    this.panel.post({ type: 'cacheInfo', tasks: result, turboVersion: version, at: Date.now() });
  }
}

async function openIfExists(file: string, missing = `File not found: ${file}`) {
  if (!fs.existsSync(file)) {
    void vscode.window.showInformationMessage(missing);
    return;
  }
  await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true, viewColumn: vscode.ViewColumn.One });
}

async function resolvePackage(ws: TurboWorkspace, arg: unknown): Promise<TurboPackage | undefined> {
  const fromArg = packageFromArg(ws, arg);
  if (fromArg) return fromArg;
  if (arg && typeof arg === 'string') {
    void vscode.window.showWarningMessage(`Turbo Pilot: package "${arg}" not found.`);
  }
  const editor = vscode.window.activeTextEditor;
  if (!arg && editor?.document.uri.scheme === 'file') {
    const pkg = findPackageForPath(ws, editor.document.uri.fsPath);
    if (pkg) return pkg;
  }
  return pickPackage(ws, { placeHolder: 'Show details for which package?', includeRoot: true });
}

export function register(tc: TurboPilot): void {
  tc.extension.subscriptions.push(
    vscode.commands.registerCommand('turboPilot.showPackageDetails', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const pkg = await resolvePackage(ws, arg);
      if (!pkg) return;
      const [panel, created] = TurboWebviewPanel.createOrShow<DetailsWebviewMessage, DetailsHostMessage>(tc.extension.extensionUri, {
        viewType: 'turboPilot.packageDetails',
        key: pkg.name,
        title: pkg.name === '//' ? 'Workspace root' : pkg.name,
        entry: 'details',
        retainContextWhenHidden: false,
        iconPath: vscode.Uri.joinPath(tc.extension.extensionUri, 'media', 'turbo.svg'),
      });
      if (created) new PackageDetailsPanel(tc, panel, pkg.name);
    }),
  );
}

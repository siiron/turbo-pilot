import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import { applyEdits, modify } from 'jsonc-parser';
import type { TurboPilot } from '../../core/context';
import { packageFromArg } from '../../core/args';
import { spawnProcess } from '../../core/process';
import { packageManagerInstallArgs } from '../../core/turboCli';
import { TurboPackage, TurboWorkspace } from '../../core/types';
import { findPackageForPath, readJsonc, workspaceGlobs } from '../../core/workspaceLoader';
import { TurboWebviewPanel } from '../../core/webviewPanel';
import { discoverGenerators, findGeneratorConfigs } from './discovery';
import { Answer, buildCustomArgs, buildWorkspaceArgs, internalDependencyVersion, packageBaseName } from './genArgs';
import { generatorScaffold } from './scaffold';
import type { DiscoveryResult, GenerateState, HostMessage, WebviewMessage, WorkspaceGenOptions, WorkspacePackageInfo } from './types';

const VIEW_TYPE = 'turboPilot.generate';
const toPosix = (p: string) => p.split(path.sep).join('/');

interface OpenOptions {
  arg?: unknown;
  select?: string;
}

const MAX_TRACKED_FILES = 2_000;

class GenerateController implements vscode.Disposable {
  private panel: TurboWebviewPanel<WebviewMessage, HostMessage> | undefined;
  private discovery: { root: string; result: Promise<DiscoveryResult> } | undefined;
  private nodeCommand: Promise<{ command: string; env?: NodeJS.ProcessEnv }> | undefined;
  private folder: { rel?: string; pkg?: string } = {};
  private select: string | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  private invalidateTimer: NodeJS.Timeout | undefined;
  /** Watchers/subscriptions of in-flight `turbo gen` runs (disposed with the controller). */
  private readonly tracking = new Set<vscode.Disposable>();

  constructor(private readonly tc: TurboPilot) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/{turbo/generators/**,plopfile.*}');
    const invalidate = (uri: vscode.Uri) => {
      if (uri.fsPath.includes(`${path.sep}node_modules${path.sep}`)) return;
      // Debounced: a checkout or template edit burst would otherwise re-run discovery (sync
      // transpile + a node loader process) once per file event.
      this.discovery = undefined;
      if (this.invalidateTimer) clearTimeout(this.invalidateTimer);
      this.invalidateTimer = setTimeout(() => this.invalidate(), 500);
    };
    watcher.onDidChange(invalidate);
    watcher.onDidCreate(invalidate);
    watcher.onDidDelete(invalidate);
    this.disposables.push(
      watcher,
      tc.workspace.onDidChange(() => {
        if (this.discovery && this.discovery.root !== tc.workspace.current?.root) this.invalidate();
        else if (this.panel) void this.postState(false);
      }),
    );
  }

  invalidate() {
    this.discovery = undefined;
    if (this.panel) void this.postState(true);
  }

  private node(): Promise<{ command: string; env?: NodeJS.ProcessEnv }> {
    this.nodeCommand ??= spawnProcess('node', ['--version'], { cwd: process.cwd(), timeoutMs: 10_000 }).then((r) =>
      r.code === 0 && /^v\d+/.test(r.stdout.trim()) ? { command: 'node' } : { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } },
    );
    return this.nodeCommand;
  }

  private discover(ws: TurboWorkspace): Promise<DiscoveryResult> {
    if (this.discovery?.root === ws.root) return this.discovery.result;
    const loaderPath = vscode.Uri.joinPath(this.tc.extension.globalStorageUri, 'turbo-pilot-gen-loader.cjs').fsPath;
    const result = (async () => {
      const node = await this.node();
      const res = await discoverGenerators({
        root: ws.root,
        packages: ws.packages.map((p) => ({ name: p.name, absPath: p.absPath, isRoot: p.isRoot })),
        loaderPath,
        node,
      });
      for (const e of res.errors) this.tc.log.warn(`Generator config ${e.configRelPath}: ${e.message}`);
      for (const w of res.warnings) this.tc.log.info(`Generators: ${w}`);
      this.tc.log.info(`Discovered ${res.generators.length} custom generator(s) in ${res.configs.length} config(s)`);
      return res;
    })().catch((e) => {
      this.tc.log.error(e);
      return { generators: [], errors: [{ configPath: '', configRelPath: '', workspace: 'root', message: String(e instanceof Error ? e.message : e) }], configs: [], warnings: [] } as DiscoveryResult;
    });
    this.discovery = { root: ws.root, result };
    return result;
  }

  private baseState(ws: TurboWorkspace | undefined): GenerateState {
    if (!ws) return { loading: false, packages: [], workspaceGlobs: [], noWorkspace: true };
    const rootPkg = readJsonc(path.join(ws.root, 'package.json')) ?? {};
    const packages: WorkspacePackageInfo[] = ws.packages
      .filter((p) => !p.isRoot)
      .map((p) => ({ name: p.name, relativePath: p.relativePath, isRoot: false, kind: /(^|\/)apps?\//.test(p.relativePath) ? 'app' : 'package' }));
    return {
      loading: true,
      root: ws.root,
      repoName: typeof rootPkg.name === 'string' ? rootPkg.name : path.basename(ws.root),
      packageManager: ws.packageManager,
      packages,
      workspaceGlobs: workspaceGlobs(ws.root, rootPkg),
      folder: this.folder.rel,
      folderPackage: this.folder.pkg,
      select: this.select,
    };
  }

  private async postState(reload: boolean) {
    const panel = this.panel;
    if (!panel) return;
    const ws = await this.tc.workspace.get();
    const state = this.baseState(ws);
    if (!ws) return panel.post({ type: 'state', state });
    if (reload || !this.discovery) panel.post({ type: 'state', state });
    const discovery = await this.discover(ws);
    if (this.panel !== panel) return;
    panel.post({ type: 'state', state: { ...state, loading: false, discovery } });
  }

  async open(opts: OpenOptions) {
    const ws = await this.tc.workspace.require();
    if (!ws) return;
    this.folder = folderFromArg(ws, opts.arg);
    this.select = opts.select;
    const [panel, created] = TurboWebviewPanel.createOrShow<WebviewMessage, HostMessage>(this.tc.extension.extensionUri, {
      viewType: VIEW_TYPE,
      title: 'Turbo Generate',
      entry: 'generate',
      initialState: this.baseState(ws),
    });
    if (!created) {
      panel.post({ type: 'select', id: opts.select ?? '', folder: this.folder.rel, folderPackage: this.folder.pkg });
      return;
    }
    this.panel = panel;
    panel.onDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });
    panel.onReady(() => void this.postState(false));
    panel.onMessage((msg) => this.onMessage(msg));
  }

  private async onMessage(msg: WebviewMessage) {
    switch (msg.type) {
      case 'refresh':
        this.discovery = undefined;
        await this.tc.workspace.refresh();
        await this.postState(true);
        break;
      case 'createGenerator':
        await vscode.commands.executeCommand('turboPilot.createGenerator');
        break;
      case 'copyCommand':
        await vscode.env.clipboard.writeText(msg.text);
        vscode.window.setStatusBarMessage('$(check) Command copied', 2500);
        break;
      case 'generate':
        await this.runCustom(msg.generatorId, msg.answers as Record<string, Answer>, !!msg.interactive);
        break;
      case 'generateWorkspace':
        await this.runWorkspace(msg.options);
        break;
    }
  }

  private async runCustom(id: string, answers: Record<string, Answer>, interactive: boolean) {
    const ws = await this.tc.workspace.require();
    if (!ws) return;
    const gen = (await this.discover(ws)).generators.find((g) => g.id === id);
    if (!gen) return void vscode.window.showErrorMessage(`Generator "${id}" not found. Try refreshing.`);
    const enc = buildCustomArgs(gen, answers, interactive);
    await this.track(ws, enc.args, `turbo gen ${gen.name}`, enc.interactive.length > 0, async (ok, files) => {
      if (ok) await offerToOpen(files, ws.root);
    });
  }

  private async runWorkspace(o: WorkspaceGenOptions) {
    const ws = await this.tc.workspace.require();
    if (!ws) return;
    const args = buildWorkspaceArgs(o);
    const label = `turbo gen workspace ${o.name}`.trim();
    await this.track(ws, args, label, true, async (ok, files) => {
      if (!ok) return;
      const pkgJson =
        (o.destination && path.join(ws.root, o.destination, 'package.json')) ||
        files.find((f) => path.basename(f) === 'package.json' && path.dirname(f) !== ws.root);
      if (!pkgJson || !fs.existsSync(pkgJson)) return void (await offerToOpen(files, ws.root));
      let added = 0;
      if (o.dependencies?.length) {
        added = addDependencies(pkgJson, o.dependencyType ?? 'dependencies', o.dependencies, internalDependencyVersion(ws.packageManager));
      }
      const doc = await vscode.workspace.openTextDocument(pkgJson);
      await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.One });
      const pkgName = (readJsonc(pkgJson) as any)?.name ?? o.name;
      const msg = added
        ? `Created ${pkgName} and added ${added} workspace ${added === 1 ? 'dependency' : 'dependencies'}. Run ${ws.packageManager} install to link them.`
        : `Created ${pkgName}. Run ${ws.packageManager} install to link it into the workspace.`;
      const pick = await vscode.window.showInformationMessage(msg, `Run ${ws.packageManager} install`);
      if (pick) await this.tc.runs.runCommand(ws.packageManager, ['install'], ws.root, { label: `${ws.packageManager} install` });
    });
  }

  /** Run turbo gen in the terminal, record created files and report back when it finishes. */
  private async track(ws: TurboWorkspace, args: string[], label: string, focusTerminal: boolean, done: (ok: boolean, files: string[]) => Promise<void>) {
    const created = new Set<string>();
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(ws.root), '**/*'), false, true, true);
    const ignored = /[\\/](node_modules|\.git|\.turbo|dist|\.next)[\\/]|turbo-gen-bundled\.cjs$/;
    watcher.onDidCreate((uri) => {
      // Capped: a dev build writing elsewhere in the repo shouldn't grow this without bound.
      if (created.size < MAX_TRACKED_FILES && !ignored.test(uri.fsPath)) created.add(uri.fsPath);
    });
    this.tracking.add(watcher);
    this.panel?.post({ type: 'running', label });
    const rec = await this.tc.runs.runTurbo(ws, args, { raw: true, label });
    if (focusTerminal) setTimeout(() => this.tc.runs.showTerminal(rec.id), 300);
    let finished = false;
    const finish = async () => {
      if (finished || rec.status === 'running') return;
      finished = true;
      sub.dispose();
      this.tracking.delete(sub);
      // give the file watcher a moment to deliver trailing events
      await new Promise((r) => setTimeout(r, 400));
      watcher.dispose();
      this.tracking.delete(watcher);
      const files = [...created].filter((f) => {
        try {
          return fs.statSync(f).isFile();
        } catch {
          return false;
        }
      });
      const ok = rec.status === 'succeeded';
      this.panel?.post({ type: 'finished', ok, files: files.map((f) => toPosix(path.relative(ws.root, f))), label });
      this.tc.workspace.scheduleRefresh(100);
      this.invalidate();
      try {
        await done(ok, files);
      } catch (e) {
        this.tc.log.error(e);
      }
    };
    const sub = this.tc.runs.onDidChange(() => void finish());
    this.tracking.add(sub);
    void finish();
  }

  dispose() {
    if (this.invalidateTimer) clearTimeout(this.invalidateTimer);
    this.tracking.forEach((d) => d.dispose());
    this.tracking.clear();
    this.disposables.forEach((d) => d.dispose());
    this.panel?.dispose();
  }
}

/** Explorer folder → path relative to the root + owning package. */
function folderFromArg(ws: TurboWorkspace, arg: unknown): { rel?: string; pkg?: string } {
  if (arg instanceof vscode.Uri) {
    let p = arg.fsPath;
    try {
      if (fs.statSync(p).isFile()) p = path.dirname(p);
    } catch {
      /* ignore */
    }
    const rel = toPosix(path.relative(ws.root, p));
    if (rel.startsWith('..') || path.isAbsolute(rel)) return {};
    const pkg = findPackageForPath(ws, p);
    return { rel, pkg: pkg && !pkg.isRoot ? pkg.name : undefined };
  }
  const pkg = packageFromArg(ws, arg);
  if (pkg && !pkg.isRoot) return { rel: pkg.relativePath, pkg: pkg.name };
  return {};
}

async function offerToOpen(files: string[], root: string) {
  if (!files.length) return;
  const rel = files.map((f) => toPosix(path.relative(root, f)));
  const label = files.length === 1 ? rel[0] : `${files.length} files`;
  const pick = await vscode.window.showInformationMessage(`Generated ${label}.`, files.length === 1 ? 'Open File' : 'Open Files', 'Reveal in Explorer');
  if (pick === 'Reveal in Explorer') {
    await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(files[0]));
  } else if (pick) {
    for (const f of files.slice(0, 10)) {
      await vscode.window.showTextDocument(vscode.Uri.file(f), { preview: false, preserveFocus: f !== files[0] });
    }
  }
}

/** Add internal dependencies to a package.json, preserving formatting. Returns how many were added. */
function addDependencies(pkgJsonPath: string, field: string, deps: string[], version: string): number {
  let text = fs.readFileSync(pkgJsonPath, 'utf8');
  const json = (readJsonc(pkgJsonPath) as any) ?? {};
  const existing = { ...(json.dependencies ?? {}), ...(json.devDependencies ?? {}), ...(json.peerDependencies ?? {}) };
  const indent = /\n(\s+)"/.exec(text)?.[1] ?? '  ';
  let added = 0;
  for (const d of deps) {
    if (existing[d] || d === json.name) continue;
    text = applyEdits(text, modify(text, [field, d], version, { formattingOptions: { insertSpaces: !indent.includes('\t'), tabSize: indent.length || 2 } }));
    added++;
  }
  if (added) fs.writeFileSync(pkgJsonPath, text, 'utf8');
  return added;
}

async function createGenerator(tc: TurboPilot, arg: unknown, controller: GenerateController) {
  const ws = await tc.workspace.require();
  if (!ws) return;
  let target: TurboPackage | undefined = arg instanceof vscode.Uri ? findPackageForPath(ws, arg.fsPath) : packageFromArg(ws, arg);
  if (!target) {
    const existing = new Set(findGeneratorConfigs(ws.root, ws.packages).map((c) => c.workspace));
    const items = ws.packages.map((p) => ({
      label: p.isRoot ? '$(root-folder) Workspace root' : `$(package) ${p.name}`,
      description: p.isRoot ? 'turbo/generators — generators for the whole repo' : p.relativePath,
      detail: existing.has(p.isRoot ? 'root' : p.name) ? 'Has a generator config — opens it' : undefined,
      pkg: p,
    }));
    const pick = await vscode.window.showQuickPick(items, { placeHolder: 'Where should the generator config live?', matchOnDescription: true });
    if (!pick) return;
    target = pick.pkg;
  }
  const isRoot = target.isRoot;
  const dir = isRoot ? ws.root : target.absPath;
  const existingConfig = findGeneratorConfigs(ws.root, isRoot ? [] : [target]).find((c) => c.workspace === (isRoot ? 'root' : target!.name));
  if (existingConfig) {
    await vscode.window.showTextDocument(vscode.Uri.file(existingConfig.configPath), { preview: false });
    vscode.window.showInformationMessage(`${toPosix(path.relative(ws.root, existingConfig.configPath))} already exists — opened it.`);
    return;
  }
  const packageDirs = ws.packages.filter((p) => !p.isRoot).map((p) => p.relativePath);
  const generatorName = isRoot ? 'module' : `${packageBaseName(target.name)}-module`;
  const files = generatorScaffold(isRoot, packageDirs, generatorName);
  for (const f of files) {
    const abs = path.join(dir, f.path);
    if (fs.existsSync(abs)) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.content, 'utf8');
  }
  const configPath = path.join(dir, files[0].path);
  await vscode.window.showTextDocument(vscode.Uri.file(configPath), { preview: false });
  controller.invalidate();

  const rootPkg = ws.packages.find((p) => p.isRoot);
  const hasTurboGen = !!rootPkg?.allDependencies['@turbo/gen'] || fs.existsSync(path.join(ws.root, 'node_modules', '@turbo', 'gen'));
  const actions = hasTurboGen ? ['Open Generate UI'] : ['Add @turbo/gen', 'Open Generate UI'];
  const pick = await vscode.window.showInformationMessage(
    `Created ${toPosix(path.relative(ws.root, configPath))} with a sample "${generatorName}" generator.${hasTurboGen ? '' : ' Add @turbo/gen as a dev dependency for its types.'}`,
    ...actions,
  );
  if (pick === 'Add @turbo/gen') {
    const install = packageManagerInstallArgs(ws.packageManager, '@turbo/gen');
    await tc.runs.runCommand(install.command, install.args, ws.root, { label: `add @turbo/gen` });
  } else if (pick === 'Open Generate UI') {
    await controller.open({ arg: isRoot ? undefined : target, select: `${isRoot ? 'root' : target.name}/${generatorName}` });
  }
}

export function register(tc: TurboPilot): void {
  const controller = new GenerateController(tc);
  tc.extension.subscriptions.push(
    controller,
    vscode.commands.registerCommand('turboPilot.generate', (arg?: unknown) => controller.open({ arg })),
    vscode.commands.registerCommand('turboPilot.generateWorkspace', (arg?: unknown) => controller.open({ arg, select: 'workspace' })),
    vscode.commands.registerCommand('turboPilot.createGenerator', (arg?: unknown) => createGenerator(tc, arg, controller)),
  );
}

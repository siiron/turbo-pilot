import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { TurboWebviewPanel } from '../../core/webviewPanel';
import { packageManagerInstallArgs } from '../../core/turboCli';
import { spawnProcess, stripAnsi, toCommandLine } from '../../core/process';
import type { TurboWorkspace } from '../../core/types';
import {
  blogUrl,
  codemodDocsUrl,
  CodemodInfo,
  detectLegacyConfig,
  groupVersions,
  migrationPlan,
  normalizeVersion,
  parseSchemaVersion,
  releaseNotesUrl,
  RELEASES_URL,
  TurboVersions,
  UPGRADE_GUIDE_URL,
  upgradeKind,
} from './codemodCatalog';
import {
  compareSnapshots,
  gitChangedFiles,
  gitStatus,
  previewInSandbox,
  PreviewResult,
  readDeclaredTurbo,
  readInstalledTurboVersion,
  snapshotFiles,
  TransformResult,
} from './codemodToolkit';
import type {
  ApplyLogLine,
  CodemodEntry,
  FileChange,
  GitInfo,
  HostMessage,
  RegistryInfo,
  VersionInfo,
  ViewModel,
  WebviewMessage,
  WizardState,
  WizardStep,
} from './protocol';
import { WIZARD_STEPS } from './protocol';
import type { MigrateService } from './service';

const STATE_KEY = 'turboPilot.migrate.wizards';
const MAX_LOG_LINES = 800;

function stepIndex(step: WizardStep) {
  return WIZARD_STEPS.findIndex((s) => s.id === step);
}

/** One migrate wizard (webview panel) per Turborepo root. Resumable via workspaceState. */
export class MigrateWizard {
  private static readonly wizards = new Map<string, MigrateWizard>();

  private state: WizardState;
  private versions: VersionInfo = { usesPipeline: false, legacyFindings: [] };
  private registry: RegistryInfo = { status: 'loading', distTags: {}, groups: [], prereleases: [] };
  private git: GitInfo = { status: 'loading', files: [] };
  private turboVersions: TurboVersions | undefined;
  private catalog: CodemodInfo[] = [];
  private busy: string | undefined;
  private abort: AbortController | undefined;
  private preview: PreviewResult | undefined;
  private previewSteps = new Map<string, PreviewResult['steps'][number]>();

  static async open(svc: MigrateService, ws: TurboWorkspace, opts: { target?: string } = {}) {
    const existing = MigrateWizard.wizards.get(ws.root);
    if (existing) {
      existing.panel.reveal();
      if (opts.target && existing.state.applyStatus === 'idle') existing.setTarget('specific', opts.target);
      return existing;
    }
    const [panel] = TurboWebviewPanel.createOrShow<WebviewMessage, HostMessage>(svc.tc.extension.extensionUri, {
      viewType: 'turboPilot.migrate',
      title: 'Migrate Turborepo',
      entry: 'migrate',
      key: ws.root,
      iconPath: vscode.Uri.joinPath(svc.tc.extension.extensionUri, 'media', 'turbo.svg'),
    });
    const w = new MigrateWizard(svc, ws, panel);
    MigrateWizard.wizards.set(ws.root, w);
    panel.onDispose(() => {
      w.abort?.abort();
      MigrateWizard.wizards.delete(ws.root);
    });
    if (opts.target) w.pendingTarget = opts.target;
    void w.load();
    return w;
  }

  private pendingTarget: string | undefined;

  private constructor(
    private readonly svc: MigrateService,
    private ws: TurboWorkspace,
    private readonly panel: TurboWebviewPanel<WebviewMessage, HostMessage>,
  ) {
    const saved = this.allSaved()[ws.root];
    this.state = saved ? { ...saved, root: ws.root } : this.freshState();
    // Anything that was running when the panel closed is no longer running.
    for (const c of this.state.codemods) if (c.status === 'running') c.status = 'pending';
    for (const k of ['previewStatus', 'applyStatus', 'installStatus', 'verifyStatus'] as const) {
      if (this.state[k] === 'running') this.state[k] = 'failed';
    }
    // Preview contents are in-memory only.
    if (this.state.previewStatus === 'succeeded') {
      for (const c of this.state.codemods) if (c.status === 'previewed') c.files = c.files ?? [];
    }
    panel.onReady(() => this.push());
    panel.onMessage((m) => this.onMessage(m));
  }

  private get tc() {
    return this.svc.tc;
  }

  private freshState(): WizardState {
    return {
      root: this.ws.root,
      rootName: path.basename(this.ws.root),
      packageManager: this.ws.packageManager,
      step: 'overview',
      maxStep: 0,
      targetChoice: 'latest',
      includePrereleases: false,
      force: false,
      catalogSource: 'loading',
      codemods: [],
      previewStatus: 'idle',
      applyStatus: 'idle',
      installStatus: 'idle',
      verifyStatus: 'idle',
      log: [],
      startedAt: Date.now(),
    };
  }

  private allSaved(): Record<string, WizardState> {
    return this.tc.extension.workspaceState.get<Record<string, WizardState>>(STATE_KEY) ?? {};
  }

  private persist() {
    const all = this.allSaved();
    all[this.ws.root] = { ...this.state, log: this.state.log.slice(-MAX_LOG_LINES) };
    void this.tc.extension.workspaceState.update(STATE_KEY, all);
  }

  // -------------------------------------------------------------------------------------------
  // Loading

  private async load(force = false) {
    this.ws = (await this.tc.workspace.get()) ?? this.ws;
    this.state.packageManager = this.ws.packageManager;
    this.setBusy('Inspecting workspace…');
    this.push();
    await Promise.all([this.loadVersions(), this.loadGit(), this.loadRegistry(force), this.loadCatalog(force)]);
    if (this.pendingTarget && this.state.applyStatus === 'idle') {
      this.state.targetChoice = this.pendingTarget === this.registry.latest ? 'latest' : 'specific';
      this.state.specificVersion = this.pendingTarget;
      this.pendingTarget = undefined;
    }
    this.recomputePlan();
    this.setBusy(undefined);
    this.push();
  }

  private async loadVersions() {
    const root = this.ws.root;
    const declared = readDeclaredTurbo(root);
    const installed = readInstalledTurboVersion(root);
    const schema = parseSchemaVersion(this.ws.turboJson.$schema);
    const v: VersionInfo = {
      installed,
      declared: declared.range,
      declaredIn: declared.field,
      schemaUrl: this.ws.turboJson.$schema,
      schemaLabel: schema?.label,
      schemaVersion: schema?.version,
      usesPipeline: !!this.ws.turboJson.pipeline && !this.ws.turboJson.tasks,
      legacyFindings: detectLegacyConfig(this.ws.turboJson),
    };
    // Only ask the CLI when it will not download turbo through npx/dlx.
    const inv = this.tc.cli.resolve(root, this.ws.packageManager);
    if (!inv.prefixArgs.includes('turbo')) {
      try {
        v.cli = await this.tc.cli.version(root, this.ws.packageManager);
        v.cliSource = inv.command.includes('node_modules') ? 'local' : inv.command === 'turbo' ? 'global (PATH)' : 'configured';
      } catch {
        /* ignore */
      }
    }
    this.versions = v;
    this.state.fromVersion = installed ?? normalizeVersion(v.cli) ?? normalizeVersion(declared.range) ?? (v.usesPipeline ? '1.13.4' : undefined);
  }

  private async loadGit() {
    this.git = { status: 'loading', files: [] };
    try {
      this.git = await gitStatus(this.ws.root);
    } catch {
      this.git = { status: 'unavailable', files: [] };
    }
  }

  private async loadRegistry(force = false) {
    this.registry = { status: 'loading', distTags: {}, groups: [], prereleases: [] };
    this.push();
    try {
      const v = await this.svc.versions(this.ws.root, force);
      this.turboVersions = v;
      this.registry = this.registryInfo(v);
    } catch (e) {
      this.registry = { status: 'error', error: e instanceof Error ? e.message : String(e), distTags: {}, groups: [], prereleases: [] };
    }
  }

  private registryInfo(v: TurboVersions): RegistryInfo {
    return {
      status: 'ok',
      latest: v.latest,
      canary: v.canary,
      distTags: v.distTags,
      groups: groupVersions(v.all, false),
      prereleases: v.all.filter((x) => x.includes('-')).slice(0, 60),
    };
  }

  private async loadCatalog(force = false) {
    this.state.catalogSource = 'loading';
    this.push();
    const res = await this.svc.catalog(force);
    this.catalog = res.transforms;
    this.state.catalogSource = res.source;
    this.state.codemodPackageVersion = res.version;
    if (res.error) this.appendLog({ text: `Codemod metadata: using bundled table (${res.error.split('\n')[0]})`, kind: 'info' });
  }

  // -------------------------------------------------------------------------------------------
  // Derived values

  private get effectiveFrom(): string | undefined {
    return normalizeVersion(this.state.fromOverride) ?? this.state.fromVersion;
  }

  private get targetVersion(): string | undefined {
    switch (this.state.targetChoice) {
      case 'latest':
        return this.registry.latest;
      case 'canary':
        return this.registry.canary;
      default:
        return normalizeVersion(this.state.specificVersion);
    }
  }

  private get selected(): CodemodEntry[] {
    return this.state.codemods.filter((c) => c.selected);
  }

  /** Rebuild the codemod list for from -> to (keeps selection, resets statuses when the plan changed). */
  private recomputePlan() {
    if (this.state.applyStatus !== 'idle') return; // plan is frozen once applying started
    const from = this.effectiveFrom;
    const to = this.targetVersion;
    if (!from || !to || !this.catalog.length) {
      if (this.state.catalogSource !== 'loading') this.state.codemods = [];
      return;
    }
    const plan = migrationPlan(this.catalog, from, to);
    const prev = new Map(this.state.codemods.map((c) => [c.name, c]));
    const sameNames = plan.length === this.state.codemods.length && plan.every((p, i) => this.state.codemods[i]?.name === p.name);
    this.state.codemods = plan.map((p) => {
      const old = prev.get(p.name);
      return {
        name: p.name,
        description: p.description,
        introducedIn: p.introducedIn,
        idempotent: p.idempotent,
        docsUrl: codemodDocsUrl(p.name),
        selected: old?.selected ?? true,
        status: sameNames && old ? old.status : 'pending',
        done: sameNames ? old?.done : undefined,
        files: sameNames ? old?.files : undefined,
        error: sameNames ? old?.error : undefined,
      };
    });
    if (!sameNames) this.invalidatePreview();
  }

  private invalidatePreview() {
    this.preview = undefined;
    this.previewSteps.clear();
    this.state.combined = undefined;
    this.state.previewStatus = 'idle';
    this.state.previewError = undefined;
    for (const c of this.state.codemods) {
      if (c.status === 'previewed' || c.status === 'no-changes' || c.status === 'failed') {
        c.status = 'pending';
        c.files = undefined;
        c.error = undefined;
      }
    }
    this.svc.previews.clearBucket(this.bucket(''));
  }

  private bucket(suffix: string) {
    return `${path.basename(this.ws.root)}-${this.state.startedAt}${suffix ? '-' + suffix : ''}`;
  }

  private installCommand(): { command: string; args: string[]; catalog?: string } | undefined {
    const to = this.targetVersion;
    if (!to) return undefined;
    const pm = this.ws.packageManager;
    if (this.versions.declared?.startsWith('catalog:')) {
      const file = pm === 'pnpm' ? 'pnpm-workspace.yaml' : pm === 'yarn' ? '.yarnrc.yml' : undefined;
      if (file) return { command: pm, args: ['install'], catalog: file };
    }
    const cmd = packageManagerInstallArgs(pm, `turbo@${to}`);
    if (this.versions.declaredIn === 'dependencies') cmd.args = cmd.args.filter((a) => a !== '-D' && a !== '-d');
    return cmd;
  }

  private model(): ViewModel {
    const to = this.targetVersion;
    const install = this.installCommand();
    return {
      state: this.state,
      versions: this.versions,
      registry: this.registry,
      git: this.git,
      targetVersion: to,
      effectiveFrom: this.effectiveFrom,
      upgradeKind: upgradeKind(this.effectiveFrom, to),
      busy: this.busy,
      installCommand: install ? (install.catalog ? `update ${install.catalog} catalog → ${toCommandLine(install.command, install.args)}` : toCommandLine(install.command, install.args)) : undefined,
      releaseNotesUrl: to ? releaseNotesUrl(to) : undefined,
      blogUrl: to ? blogUrl(to) : undefined,
      upgradeGuideUrl: UPGRADE_GUIDE_URL,
      releasesUrl: RELEASES_URL,
    };
  }

  private push() {
    this.persist();
    this.panel.post({ type: 'model', model: this.model() });
  }

  private setBusy(label: string | undefined) {
    this.busy = label;
    this.panel.post({ type: 'busy', busy: label });
  }

  private appendLog(line: ApplyLogLine) {
    this.state.log.push(line);
    if (this.state.log.length > MAX_LOG_LINES * 1.5) this.state.log = this.state.log.slice(-MAX_LOG_LINES);
    this.panel.post({ type: 'log', line });
  }

  /** Stream process output into the log, line by line. */
  private sink(kind?: ApplyLogLine['kind']) {
    let pending = '';
    return (text: string, stream?: 'out' | 'err') => {
      pending += stripAnsi(text).replace(/\r(?!\n)/g, '\n');
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) this.appendLog({ text: l, kind: stream === 'err' ? 'err' : kind });
    };
  }

  // -------------------------------------------------------------------------------------------
  // Messages

  private async onMessage(m: WebviewMessage) {
    switch (m.type) {
      case 'refresh':
        await this.load(true);
        return;
      case 'goto':
        this.goto(m.step);
        return;
      case 'setTarget':
        this.setTarget(m.choice, m.version);
        return;
      case 'setFrom':
        this.state.fromOverride = m.version?.trim() || undefined;
        this.recomputePlan();
        this.push();
        return;
      case 'setPrereleases':
        this.state.includePrereleases = m.on;
        this.push();
        return;
      case 'setForce':
        this.state.force = m.on;
        this.push();
        return;
      case 'toggleCodemod': {
        const c = this.state.codemods.find((x) => x.name === m.name);
        if (c) c.selected = m.on;
        this.state.combined = undefined;
        this.push();
        return;
      }
      case 'selectAll':
        for (const c of this.state.codemods) if (!c.done) c.selected = m.on;
        this.state.combined = undefined;
        this.push();
        return;
      case 'dryRun':
        await this.dryRun(m.name);
        return;
      case 'openDiff':
        await this.openDiff(m.name, m.path);
        return;
      case 'openRepoFile': {
        const abs = path.join(this.ws.root, m.path);
        if (fs.existsSync(abs)) await vscode.window.showTextDocument(vscode.Uri.file(abs), { preview: true, viewColumn: vscode.ViewColumn.One });
        return;
      }
      case 'apply':
        await this.apply();
        return;
      case 'install':
        await this.install();
        return;
      case 'verify':
        await this.verify(m.kind);
        return;
      case 'finish':
        await this.finish();
        return;
      case 'cancel':
        this.abort?.abort();
        return;
      case 'clearLog':
        this.state.log = [];
        this.push();
        return;
      case 'reset':
        await this.reset();
        return;
      case 'openScm':
        await vscode.commands.executeCommand('workbench.view.scm');
        return;
    }
  }

  private goto(step: WizardStep) {
    const idx = stepIndex(step);
    if (idx < 0) return;
    if (step !== 'overview' && !this.canLeaveOverview()) {
      void vscode.window.showWarningMessage(this.overviewBlocker() ?? 'Complete the overview first.');
      return;
    }
    this.state.step = step;
    this.state.maxStep = Math.max(this.state.maxStep, idx);
    this.push();
  }

  private overviewBlocker(): string | undefined {
    if (!this.targetVersion) return 'Choose a target version.';
    if (!this.effectiveFrom) return 'Could not detect the current turbo version: enter it manually.';
    if (this.git.status === 'dirty' && !this.state.force && this.state.applyStatus === 'idle')
      return 'Your git working tree has uncommitted changes. Commit or stash them, or check "Force".';
    return undefined;
  }

  private canLeaveOverview() {
    return !this.overviewBlocker();
  }

  setTarget(choice: WizardState['targetChoice'], version?: string) {
    if (this.state.applyStatus !== 'idle') return;
    this.state.targetChoice = choice;
    if (version !== undefined) this.state.specificVersion = version;
    if (choice === 'specific' && !this.state.specificVersion) this.state.specificVersion = this.registry.latest;
    this.recomputePlan();
    this.push();
  }

  private async reset() {
    if (this.state.applyStatus !== 'idle' && !this.state.completedAt) {
      const ok = await vscode.window.showWarningMessage(
        'Start a new migration? The progress of the current one will be discarded (changes already written to disk stay).',
        { modal: true },
        'Start Over',
      );
      if (ok !== 'Start Over') return;
    }
    this.abort?.abort();
    this.invalidatePreview();
    this.state = this.freshState();
    await this.load(true);
  }

  // -------------------------------------------------------------------------------------------
  // Dry run

  private async dryRun(name?: string) {
    if (this.busy) return;
    const to = this.targetVersion;
    const sel = this.selected.filter((c) => !c.done);
    let chain: CodemodEntry[];
    if (name) {
      const target = this.state.codemods.find((c) => c.name === name);
      if (!target) return;
      const idx = this.state.codemods.indexOf(target);
      chain = this.state.codemods.filter((c, i) => i <= idx && (c.selected || c === target) && !c.done);
    } else chain = sel;
    if (!chain.length) {
      void vscode.window.showInformationMessage('No codemods selected.');
      return;
    }
    const isFull = !name || (chain.length === sel.length && chain.every((c, i) => sel[i] === c));
    this.abort = new AbortController();
    this.setBusy(name ? `Dry run: ${name}…` : `Dry run of ${chain.length} codemods…`);
    for (const c of chain) {
      c.status = 'running';
      c.error = undefined;
    }
    if (isFull) this.state.previewStatus = 'running';
    this.state.previewError = undefined;
    this.push();
    this.appendLog({ text: `Dry run (sandbox copy): ${chain.map((c) => c.name).join(', ')}`, kind: 'cmd' });
    try {
      const res = await previewInSandbox(this.svc.toolkit, this.ws.root, chain.map((c) => c.name), {
        toVersion: to,
        signal: this.abort.signal,
        onOutput: this.sink(),
        onStep: (step) => {
          const c = this.state.codemods.find((x) => x.name === step.name);
          if (!c) return;
          this.previewSteps.set(step.name, step);
          this.applyResult(c, step.result, step.files, 'previewed');
          this.push();
        },
      });
      if (isFull) {
        this.preview = res;
        this.state.combined = res.combined;
        this.state.previewStatus = 'succeeded';
      }
      const changed = res.steps.filter((s) => s.files.length).length;
      this.appendLog({ text: `Dry run finished: ${changed} of ${res.steps.length} codemods would change files (${res.combined.length} files total).`, kind: 'ok' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      for (const c of chain) if (c.status === 'running') c.status = 'pending';
      if (isFull) this.state.previewStatus = 'failed';
      this.state.previewError = msg;
      this.appendLog({ text: msg, kind: 'err' });
    } finally {
      this.abort = undefined;
      this.setBusy(undefined);
      this.push();
    }
  }

  private applyResult(c: CodemodEntry, result: TransformResult | undefined, files: FileChange[], changedStatus: 'previewed' | 'applied') {
    c.files = files;
    const fileErr = result && Object.entries(result.changes).find(([, v]) => v.error);
    if (result?.fatalError || fileErr) {
      c.status = 'failed';
      c.error = result?.fatalError ?? `${fileErr![0]}: ${fileErr![1].error}`;
    } else {
      c.status = files.length ? changedStatus : 'no-changes';
      c.error = undefined;
    }
  }

  private async openDiff(name: string | undefined, rel: string) {
    if (name) {
      const step = this.previewSteps.get(name);
      if (!step || !step.after.has(rel) && !step.before.has(rel)) {
        const pick = await vscode.window.showInformationMessage(`The preview for ${name} has expired. Run the dry run again?`, 'Dry Run');
        if (pick) await this.dryRun(name);
        return;
      }
      await this.svc.openDiff(
        this.ws.root,
        rel,
        { bucket: this.bucket(`${name}-after`), content: step.after.get(rel) ?? '' },
        { bucket: this.bucket(`${name}-before`), content: step.before.get(rel) },
        `${rel} (${name})`,
      );
      return;
    }
    if (!this.preview || !this.preview.final.has(rel) && !this.preview.original.has(rel)) {
      const pick = await vscode.window.showInformationMessage('The combined preview has expired. Run the dry run again?', 'Dry Run');
      if (pick) await this.dryRun();
      return;
    }
    await this.svc.openDiff(this.ws.root, rel, { bucket: this.bucket('final'), content: this.preview.final.get(rel) ?? '' }, undefined, `${rel} (current ↔ after all codemods)`);
  }

  // -------------------------------------------------------------------------------------------
  // Apply / install / verify

  private async apply() {
    if (this.busy) return;
    const blocker = this.overviewBlocker();
    if (blocker) {
      void vscode.window.showWarningMessage(blocker);
      return;
    }
    await this.loadGit();
    if (this.git.status === 'dirty' && !this.state.force) {
      this.push();
      void vscode.window.showWarningMessage('The git working tree is not clean. Commit/stash your changes or enable "Force" on the Overview step.');
      return;
    }
    const todo = this.selected.filter((c) => !c.done);
    const to = this.targetVersion;
    this.abort = new AbortController();
    this.state.applyStatus = 'running';
    this.setBusy('Applying codemods…');
    this.push();
    this.appendLog({ text: `Applying ${todo.length} codemod(s) to ${this.ws.root} (target ${to})`, kind: 'cmd' });
    if (this.versions.installed) {
      // Like `codemod migrate`: stop the daemon so it does not hold on to stale config.
      await this.tc.cli.exec(this.ws.root, this.ws.packageManager, ['daemon', 'stop'], { timeoutMs: 20_000 }).catch(() => undefined);
    }
    let failed = false;
    try {
      for (const c of todo) {
        if (this.abort.signal.aborted) throw new Error('Cancelled');
        c.status = 'running';
        this.push();
        this.appendLog({ text: `▸ ${c.name}`, kind: 'cmd' });
        const before = await snapshotFiles(this.ws.root);
        const [result] = await this.svc.toolkit.run(this.ws.root, [c.name], { toVersion: to, onOutput: this.sink(), signal: this.abort.signal });
        const after = await snapshotFiles(this.ws.root);
        this.applyResult(c, result, compareSnapshots(before, after), 'applied');
        const isFailed = (c.status as CodemodEntry['status']) === 'failed';
        c.done = !isFailed;
        this.appendLog({
          text: isFailed ? `✗ ${c.name}: ${c.error}` : c.files?.length ? `✓ ${c.name}: ${c.files.map((f) => f.path).join(', ')}` : `✓ ${c.name}: no changes needed`,
          kind: isFailed ? 'err' : 'ok',
        });
        this.push();
        if (isFailed) {
          failed = true;
          break;
        }
      }
      this.state.applyStatus = failed ? 'failed' : 'succeeded';
    } catch (e) {
      for (const c of todo) if (c.status === 'running') c.status = 'pending';
      this.state.applyStatus = 'failed';
      this.appendLog({ text: e instanceof Error ? e.message : String(e), kind: 'err' });
    } finally {
      this.abort = undefined;
      this.setBusy(undefined);
      this.push();
      void this.tc.workspace.refresh();
    }
  }

  private async install() {
    if (this.busy) return;
    const cmd = this.installCommand();
    const to = this.targetVersion;
    if (!cmd || !to) return;
    this.abort = new AbortController();
    this.state.installStatus = 'running';
    this.state.installError = undefined;
    this.setBusy(`Installing turbo@${to}…`);
    this.push();
    try {
      if (cmd.catalog) this.updateCatalog(cmd.catalog, to);
      this.appendLog({ text: `$ ${toCommandLine(cmd.command, cmd.args)}`, kind: 'cmd' });
      const res = await spawnProcess(cmd.command, cmd.args, {
        cwd: this.ws.root,
        signal: this.abort.signal,
        timeoutMs: 15 * 60_000,
        maxBuffer: 64_000,
        onStdout: this.sink(),
        onStderr: this.sink(),
      });
      if (this.abort.signal.aborted) throw new Error('Cancelled');
      if (res.code !== 0) throw new Error(`${cmd.command} exited with code ${res.code}`);
      this.tc.cli.clearCache();
      const installed = readInstalledTurboVersion(this.ws.root);
      this.versions.installed = installed;
      this.versions.declared = readDeclaredTurbo(this.ws.root).range;
      if (installed && normalizeVersion(installed) !== normalizeVersion(to)) {
        throw new Error(`Expected turbo@${to} but node_modules contains ${installed}.`);
      }
      this.state.installStatus = 'succeeded';
      this.appendLog({ text: `✓ turbo ${installed ?? to} installed`, kind: 'ok' });
    } catch (e) {
      this.state.installStatus = 'failed';
      this.state.installError = e instanceof Error ? e.message : String(e);
      this.appendLog({ text: this.state.installError, kind: 'err' });
    } finally {
      this.abort = undefined;
      this.setBusy(undefined);
      await this.tc.workspace.refresh();
      this.ws = this.tc.workspace.current ?? this.ws;
      this.push();
    }
  }

  /** pnpm/yarn catalogs: bump `turbo` in the catalog file (like `codemod migrate`). */
  private updateCatalog(file: string, version: string) {
    const abs = path.join(this.ws.root, file);
    const doc = parseDocument(fs.readFileSync(abs, 'utf8'));
    const name = this.versions.declared!.slice('catalog:'.length);
    const keyPath = !name || name === 'default' ? ['catalog', 'turbo'] : ['catalogs', name, 'turbo'];
    const current = doc.getIn(keyPath);
    if (typeof current !== 'string') throw new Error(`Could not find turbo in the ${name || 'default'} catalog of ${file}.`);
    const prefix = current.match(/^([^\d]*)/)?.[1] ?? '^';
    doc.setIn(keyPath, `${prefix}${version}`);
    fs.writeFileSync(abs, doc.toString());
    this.appendLog({ text: `Updated turbo to ${prefix}${version} in ${file}`, kind: 'ok' });
  }

  private async verify(kind: 'ls' | 'dry') {
    if (this.busy) return;
    const ws = (await this.tc.workspace.refresh()) ?? this.ws;
    this.ws = ws;
    this.tc.cli.clearCache();
    const task = ws.taskNames.includes('build') ? 'build' : ws.taskNames[0];
    const args = kind === 'ls' ? ['ls'] : ['run', task ?? 'build', '--dry'];
    this.abort = new AbortController();
    this.state.verifyStatus = 'running';
    this.state.verifyCommand = `turbo ${args.join(' ')}`;
    this.state.verifyOutput = undefined;
    this.setBusy(`Verifying: turbo ${args.join(' ')}…`);
    this.push();
    this.appendLog({ text: `$ ${this.tc.cli.commandLine(ws.root, ws.packageManager, args)}`, kind: 'cmd' });
    try {
      const res = await this.tc.cli.exec(ws.root, ws.packageManager, args, { signal: this.abort.signal, timeoutMs: 180_000, maxBuffer: 64_000, onStdout: this.sink(), onStderr: this.sink() });
      const out = stripAnsi(`${res.stdout}\n${res.stderr}`).trim();
      this.state.verifyOutput = out.split(/\r?\n/).slice(-40).join('\n');
      this.state.verifyStatus = res.code === 0 ? 'succeeded' : 'failed';
      this.appendLog({ text: res.code === 0 ? '✓ turbo accepted the configuration' : `✗ turbo exited with code ${res.code}`, kind: res.code === 0 ? 'ok' : 'err' });
    } catch (e) {
      this.state.verifyStatus = 'failed';
      this.state.verifyOutput = e instanceof Error ? e.message : String(e);
    } finally {
      this.abort = undefined;
      this.setBusy(undefined);
      this.push();
    }
  }

  private async finish() {
    const files = await gitChangedFiles(this.ws.root);
    if (files) this.state.changedFiles = files;
    else {
      const set = new Set<string>();
      for (const c of this.state.codemods) for (const f of c.files ?? []) if (c.status === 'applied') set.add(f.path);
      if (this.state.installStatus === 'succeeded') set.add('package.json');
      this.state.changedFiles = [...set].sort();
    }
    this.state.completedAt = Date.now();
    this.goto('summary');
    void this.loadGit().then(() => this.push());
  }
}

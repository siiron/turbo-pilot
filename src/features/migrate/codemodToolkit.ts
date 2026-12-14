// Node-side helpers around @turbo/codemod (no vscode import).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import fg from 'fast-glob';
import semver from 'semver';
import { spawnProcess, stripAnsi } from '../../core/process';
import { CodemodInfo, parseCodemodCliOutput, parseNpmView, TurboVersions } from './codemodCatalog';
import { LIST_MARKER, RESULT_MARKER, RUNNER_SCRIPT, START_MARKER } from './runnerScript';
import type { FileChange } from './protocol';

export interface TransformFileResult {
  action: 'modified' | 'unchanged' | 'skipped' | 'error';
  additions: number;
  deletions: number;
  error?: string;
}

export interface TransformResult {
  name: string;
  changes: Record<string, TransformFileResult>;
  fatalError?: string;
}

export interface OutputSink {
  (text: string, kind?: 'out' | 'err'): void;
}

/** Parse the runner's stdout into structured records + plain log text. */
export function parseRunnerOutput(stdout: string): { list?: CodemodInfo[]; started: string[]; results: TransformResult[]; log: string } {
  const results: TransformResult[] = [];
  const started: string[] = [];
  let list: CodemodInfo[] | undefined;
  const log: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(LIST_MARKER)) list = JSON.parse(line.slice(LIST_MARKER.length));
    else if (line.startsWith(START_MARKER)) started.push(JSON.parse(line.slice(START_MARKER.length)).name);
    else if (line.startsWith(RESULT_MARKER)) results.push(JSON.parse(line.slice(RESULT_MARKER.length)));
    else log.push(line);
  }
  return { list, started, results, log: log.join('\n') };
}

/** Line-based diff stats (LCS on lines; files here are small JSON configs). */
export function diffStats(before: string | undefined, after: string | undefined): { additions: number; deletions: number } {
  const a = (before ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = (after ?? '').replace(/\r\n/g, '\n').split('\n');
  if (before === undefined) return { additions: b.length, deletions: 0 };
  if (after === undefined) return { additions: 0, deletions: a.length };
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) return { additions: m, deletions: n };
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const common = dp[0][0];
  return { additions: m - common, deletions: n - common };
}

/** Files the transforms read or write (copied into the sandbox). */
const SANDBOX_GLOBS = ['**/package.json', '**/turbo.json', '**/turbo.jsonc'];
const ROOT_FILES = [
  'pnpm-workspace.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.yarnrc.yml',
  '.npmrc',
  '.nvmrc',
];
const IGNORE = ['**/node_modules/**', '**/.git/**', '**/.turbo/**', '**/dist/**', '**/.next/**', '**/build/**', '**/out/**', '**/coverage/**'];

export type Snapshot = Map<string, string>;

export async function snapshotFiles(dir: string): Promise<Snapshot> {
  const files = await fg(SANDBOX_GLOBS, { cwd: dir, ignore: IGNORE, dot: false, suppressErrors: true });
  const snap: Snapshot = new Map();
  for (const rel of files.sort()) {
    try {
      snap.set(rel, fs.readFileSync(path.join(dir, rel), 'utf8'));
    } catch {
      /* unreadable */
    }
  }
  return snap;
}

/** Changed files between two snapshots. */
export function compareSnapshots(before: Snapshot, after: Snapshot): FileChange[] {
  const out: FileChange[] = [];
  const keys = new Set([...before.keys(), ...after.keys()]);
  for (const k of [...keys].sort()) {
    const a = before.get(k);
    const b = after.get(k);
    if (a === b) continue;
    const stats = diffStats(a, b);
    out.push({ path: k, ...stats, kind: a === undefined ? 'created' : b === undefined ? 'deleted' : 'modified' });
  }
  return out;
}

/** Copy the config files of `root` to a fresh temp dir. */
async function createSandbox(root: string): Promise<{ dir: string; original: Snapshot }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turbo-pilot-migrate-'));
  const original = await snapshotFiles(root);
  for (const [rel, content] of original) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, content);
  }
  for (const f of ROOT_FILES) {
    const src = path.join(root, f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, f));
  }
  return { dir, original };
}

function removeSandbox(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* best effort */
  }
}

function hasTransformsDir(pkgDir: string) {
  return fs.existsSync(path.join(pkgDir, 'dist', 'transforms'));
}

export interface ToolkitOptions {
  /** Directory where @turbo/codemod versions are installed (extension global storage). */
  storageDir: string;
  log?: (msg: string) => void;
  /** Registry lookup override (tests). */
  npm?: string;
  node?: string;
}

/**
 * Installs @turbo/codemod into the extension's storage (once per version) and runs its transforms
 * through RUNNER_SCRIPT.
 */
export class CodemodToolkit {
  private pkgDir: Promise<{ dir: string; version: string }> | undefined;
  private readonly npm: string;
  private readonly node: string;

  constructor(private readonly opts: ToolkitOptions) {
    this.npm = opts.npm ?? 'npm';
    this.node = opts.node ?? 'node';
  }

  private get baseDir() {
    return path.join(this.opts.storageDir, 'codemod');
  }

  /** Installed versions, newest first. */
  installedVersions(): string[] {
    if (!fs.existsSync(this.baseDir)) return [];
    return fs
      .readdirSync(this.baseDir)
      .filter((v) => semver.valid(v) && fs.existsSync(path.join(this.baseDir, v, 'node_modules', '@turbo', 'codemod', 'package.json')))
      .sort(semver.rcompare);
  }

  /** Ensure a usable @turbo/codemod (latest if reachable). Memoized per session; retried after failure. */
  ensure(onOutput?: OutputSink, signal?: AbortSignal): Promise<{ dir: string; version: string }> {
    if (!this.pkgDir) {
      this.pkgDir = this.install(onOutput, signal).catch((e) => {
        this.pkgDir = undefined;
        throw e;
      });
    }
    return this.pkgDir;
  }

  private async install(onOutput?: OutputSink, signal?: AbortSignal): Promise<{ dir: string; version: string }> {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const view = await spawnProcess(this.npm, ['view', '@turbo/codemod', 'version'], { cwd: this.baseDir, timeoutMs: 30_000, signal });
    const latest = view.code === 0 ? (semver.valid(view.stdout.trim()) ?? undefined) : undefined;
    const installed = this.installedVersions();
    const version = latest ?? installed[0];
    if (!version) throw new Error(`Could not reach the npm registry to download @turbo/codemod.\n${stripAnsi(view.stderr).trim().slice(0, 500)}`);
    if (!installed.includes(version)) {
      const fallback = await this.downloadCodemod(version, installed, onOutput, signal);
      if (fallback) return this.finalize(fallback);
    }
    return this.finalize(version);
  }

  /** Install `@turbo/codemod@version` into the toolkit cache. Returns a fallback version when install fails. */
  private async downloadCodemod(
    version: string,
    installed: string[],
    onOutput?: OutputSink,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const dir = path.join(this.baseDir, version);
    const pkg = path.join(dir, 'node_modules', '@turbo', 'codemod');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'turbo-pilot-codemod', private: true }, null, 2));
    onOutput?.(`Installing @turbo/codemod@${version}…\n`);
    this.opts.log?.(`Installing @turbo/codemod@${version} into ${dir}`);
    const res = await spawnProcess(
      this.npm,
      ['install', `@turbo/codemod@${version}`, '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error', '--ignore-scripts'],
      { cwd: dir, timeoutMs: 300_000, signal, maxBuffer: 64_000, onStdout: (t) => onOutput?.(t), onStderr: (t) => onOutput?.(t, 'err') },
    );
    if (res.code !== 0 || !fs.existsSync(path.join(pkg, 'package.json'))) {
      if (installed[0]) return installed[0];
      throw new Error(`npm install @turbo/codemod@${version} failed (exit ${res.code}): ${stripAnsi(res.stderr).trim().slice(0, 800)}`);
    }
    for (const old of installed) {
      if (old !== version) fs.rmSync(path.join(this.baseDir, old), { recursive: true, force: true });
    }
    return undefined;
  }

  /**
   * Fallback when the package layout is unknown: drive the package's own CLI
   * (`codemod transform <name> <root> --force [--dry]`) and parse its human output.
   * Note: the CLI does not forward the target version (versioned $schema transform no-ops).
   */
  private async runViaCli(
    pkgDir: string,
    root: string,
    name: string,
    opts: { dryRun?: boolean; onOutput?: OutputSink; onStart?: (name: string) => void; onResult?: (r: TransformResult) => void; signal?: AbortSignal },
  ): Promise<TransformResult> {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
    const bin = typeof pkgJson.bin === 'string' ? pkgJson.bin : (Object.values(pkgJson.bin ?? {})[0] as string | undefined);
    if (!bin) throw new Error('@turbo/codemod has no CLI entry point');
    opts.onStart?.(name);
    const args = [path.join(pkgDir, bin), 'transform', name, root, '--force', ...(opts.dryRun ? ['--dry'] : [])];
    const res = await spawnProcess(this.node, args, {
      cwd: root,
      timeoutMs: 300_000,
      signal: opts.signal,
      onStdout: (t) => opts.onOutput?.(t),
      onStderr: (t) => opts.onOutput?.(t, 'err'),
    });
    const parsed = parseCodemodCliOutput(`${res.stdout}\n${res.stderr}`);
    const changes: Record<string, TransformFileResult> = {};
    for (const f of parsed.files) changes[f.file] = { action: f.action, additions: 0, deletions: 0, error: f.message };
    const result: TransformResult = {
      name,
      changes,
      fatalError: parsed.fatal ?? (res.code !== 0 ? `codemod exited with code ${res.code}` : undefined),
    };
    opts.onResult?.(result);
    return result;
  }

  private finalize(version: string) {
    const dir = path.join(this.baseDir, version, 'node_modules', '@turbo', 'codemod');
    fs.writeFileSync(path.join(this.baseDir, 'runner.cjs'), RUNNER_SCRIPT);
    return { dir, version };
  }

  private get runnerPath() {
    return path.join(this.baseDir, 'runner.cjs');
  }

  /** Live transform metadata from the installed package. */
  async list(signal?: AbortSignal): Promise<{ version: string; transforms: CodemodInfo[] }> {
    const pkg = await this.ensure(undefined, signal);
    if (!hasTransformsDir(pkg.dir)) throw new Error(`@turbo/codemod@${pkg.version} has an unknown layout (no dist/transforms)`);
    const res = await spawnProcess(this.node, [this.runnerPath, 'list', pkg.dir], { cwd: this.baseDir, timeoutMs: 60_000, signal });
    const parsed = parseRunnerOutput(res.stdout);
    if (!parsed.list) throw new Error(`Could not read codemod metadata: ${(res.stderr || res.stdout).trim().slice(0, 500)}`);
    return { version: pkg.version, transforms: parsed.list };
  }

  /**
   * Run transforms (in order) against `root`, writing files (unless dryRun). Streams the transforms'
   * log output; returns one result per transform.
   *
   * Each transform runs in its own process: @turbo/codemod caches parsed turbo.json files
   * in-process, so chaining transforms in one process (as `codemod migrate` does) can make a later
   * transform overwrite an earlier one's changes with stale content.
   */
  async run(
    root: string,
    names: string[],
    opts: { toVersion?: string; dryRun?: boolean; onOutput?: OutputSink; onStart?: (name: string) => void; onResult?: (r: TransformResult) => void; signal?: AbortSignal } = {},
  ): Promise<TransformResult[]> {
    const out: TransformResult[] = [];
    for (const name of names) {
      if (opts.signal?.aborted) throw new Error('Cancelled');
      out.push(...(await this.runOne(root, name, opts)));
    }
    return out;
  }

  private async runOne(
    root: string,
    name: string,
    opts: { toVersion?: string; dryRun?: boolean; onOutput?: OutputSink; onStart?: (name: string) => void; onResult?: (r: TransformResult) => void; signal?: AbortSignal },
  ): Promise<TransformResult[]> {
    const names = [name];
    const pkg = await this.ensure(opts.onOutput, opts.signal);
    if (!hasTransformsDir(pkg.dir)) return [await this.runViaCli(pkg.dir, root, name, opts)];
    let buffer = '';
    const results: TransformResult[] = [];
    const handleLine = (line: string) => {
      if (line.startsWith(START_MARKER)) opts.onStart?.(JSON.parse(line.slice(START_MARKER.length)).name);
      else if (line.startsWith(RESULT_MARKER)) {
        const r = JSON.parse(line.slice(RESULT_MARKER.length)) as TransformResult;
        results.push(r);
        opts.onResult?.(r);
      } else if (line.trim()) opts.onOutput?.(line + '\n');
    };
    const res = await spawnProcess(this.node, [this.runnerPath, 'run', pkg.dir], {
      cwd: root,
      timeoutMs: 300_000,
      signal: opts.signal,
      input: JSON.stringify({ root, names, toVersion: opts.toVersion, dryRun: !!opts.dryRun }),
      onStdout: (chunk) => {
        buffer += chunk;
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          handleLine(buffer.slice(0, idx).replace(/\r$/, ''));
          buffer = buffer.slice(idx + 1);
        }
      },
      onStderr: (chunk) => opts.onOutput?.(chunk, 'err'),
    });
    if (buffer) handleLine(buffer);
    if (opts.signal?.aborted) throw new Error('Cancelled');
    if (res.code === 2 || (res.code !== 0 && !results.length)) {
      throw new Error(`Codemod runner failed (exit ${res.code}): ${stripAnsi(res.stderr || res.stdout).trim().slice(0, 800)}`);
    }
    return results;
  }
}

export interface PreviewStep {
  name: string;
  result?: TransformResult;
  files: FileChange[];
  /** Content of changed files before/after this step. */
  before: Snapshot;
  after: Snapshot;
}

export interface PreviewResult {
  steps: PreviewStep[];
  combined: FileChange[];
  original: Snapshot;
  final: Snapshot;
}

/**
 * Accurate dry run: apply `names` in order to a sandbox copy of the repo's config files and
 * record the exact per-step and combined file contents.
 */
export async function previewInSandbox(
  toolkit: CodemodToolkit,
  root: string,
  names: string[],
  opts: { toVersion?: string; onOutput?: OutputSink; onStep?: (step: PreviewStep) => void; signal?: AbortSignal } = {},
): Promise<PreviewResult> {
  const { dir, original } = await createSandbox(root);
  try {
    const steps: PreviewStep[] = [];
    let current = await snapshotFiles(dir);
    for (const name of names) {
      opts.onOutput?.(`\n▸ ${name} (dry run)\n`);
      const [result] = await toolkit.run(dir, [name], { toVersion: opts.toVersion, onOutput: opts.onOutput, signal: opts.signal });
      const next = await snapshotFiles(dir);
      const files = compareSnapshots(current, next);
      const step: PreviewStep = { name, result, files, before: pick(current, files), after: pick(next, files) };
      steps.push(step);
      opts.onStep?.(step);
      current = next;
    }
    return { steps, combined: compareSnapshots(original, current), original, final: current };
  } finally {
    removeSandbox(dir);
  }
}

function pick(snap: Snapshot, files: FileChange[]): Snapshot {
  const out: Snapshot = new Map();
  for (const f of files) {
    const v = snap.get(f.path);
    if (v !== undefined) out.set(f.path, v);
  }
  return out;
}

/** `npm view turbo versions dist-tags --json` */
export async function fetchTurboVersions(cwd: string, signal?: AbortSignal, timeoutMs = 30_000): Promise<TurboVersions> {
  const res = await spawnProcess('npm', ['view', 'turbo', 'versions', 'dist-tags', '--json'], { cwd, timeoutMs, signal });
  if (res.code !== 0) throw new Error(stripAnsi(res.stderr).trim().split(/\r?\n/).slice(-3).join(' ') || `npm view failed (exit ${res.code})`);
  return parseNpmView(JSON.parse(res.stdout));
}

/** Installed turbo version from node_modules (fast, never downloads anything). */
export function readInstalledTurboVersion(root: string): string | undefined {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'turbo', 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

export function readDeclaredTurbo(root: string): { range?: string; field?: 'devDependencies' | 'dependencies' } {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg.devDependencies?.turbo) return { range: pkg.devDependencies.turbo, field: 'devDependencies' };
    if (pkg.dependencies?.turbo) return { range: pkg.dependencies.turbo, field: 'dependencies' };
  } catch {
    /* ignore */
  }
  return {};
}

// ---------------------------------------------------------------------------------------------
// git

export async function gitStatus(root: string): Promise<{ status: 'clean' | 'dirty' | 'not-a-repo' | 'unavailable'; files: { code: string; path: string }[]; branch?: string }> {
  const res = await spawnProcess('git', ['status', '--porcelain=v1', '--branch'], { cwd: root, timeoutMs: 20_000 });
  if (res.code !== 0) {
    if (/not a git repository/i.test(res.stderr)) return { status: 'not-a-repo', files: [] };
    return { status: 'unavailable', files: [] };
  }
  return parseGitStatus(res.stdout);
}

export function parseGitStatus(stdout: string): { status: 'clean' | 'dirty'; files: { code: string; path: string }[]; branch?: string } {
  const files: { code: string; path: string }[] = [];
  let branch: string | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('## ')) {
      branch = line.slice(3).split('...')[0].replace(/^No commits yet on /, '');
      continue;
    }
    files.push({ code: line.slice(0, 2), path: line.slice(3).replace(/^"(.*)"$/, '$1') });
  }
  return { status: files.length ? 'dirty' : 'clean', files, branch };
}

/** Files changed in the working tree (tracked diff + untracked). */
export async function gitChangedFiles(root: string): Promise<string[] | undefined> {
  const res = await spawnProcess('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: root, timeoutMs: 20_000 });
  if (res.code !== 0) return undefined;
  return parseGitStatus(res.stdout).files.map((f) => (f.path.includes(' -> ') ? f.path.split(' -> ')[1] : f.path));
}

// Discovery of custom `turbo gen` generators (pure Node, no vscode import).
import fs from 'node:fs';
import path from 'node:path';
import { transform } from 'sucrase';
import { spawnProcess } from '../../core/process';
import { assignRunNames } from './genArgs';
import { LOADER_SCRIPT, RESULT_MARKER } from './loaderScript';
import type { ConfigLoadError, DiscoveryResult, GeneratorInfo, PromptInfo } from './types';

/** Same lookup order as @turbo/gen. */
export const CONFIG_EXTENSIONS = ['ts', 'js', 'cjs', 'mts', 'mjs'];
const GENERATORS_DIR = path.join('turbo', 'generators');

export interface ConfigLocation {
  configPath: string;
  /** "root" or the owning package name. */
  workspace: string;
  /** Directory actions are resolved against (repo root or package dir). */
  destBasePath: string;
}

export interface DiscoveryPackage {
  name: string;
  absPath: string;
  isRoot: boolean;
}

const toPosix = (p: string) => p.split(path.sep).join('/');

/** Generator config files at the root (first match, plopfile fallback) and in every package. */
export function findGeneratorConfigs(root: string, packages: DiscoveryPackage[]): ConfigLocation[] {
  const out: ConfigLocation[] = [];
  const rootCandidates = [...CONFIG_EXTENSIONS.map((e) => path.join(GENERATORS_DIR, `config.${e}`)), ...CONFIG_EXTENSIONS.map((e) => `plopfile.${e}`)];
  for (const rel of rootCandidates) {
    const f = path.join(root, rel);
    if (fs.existsSync(f)) {
      out.push({ configPath: f, workspace: 'root', destBasePath: root });
      break;
    }
  }
  for (const pkg of packages) {
    if (pkg.isRoot || path.normalize(pkg.absPath) === path.normalize(root)) continue;
    for (const e of CONFIG_EXTENSIONS) {
      const f = path.join(pkg.absPath, GENERATORS_DIR, `config.${e}`);
      if (fs.existsSync(f)) out.push({ configPath: f, workspace: pkg.name, destBasePath: pkg.absPath });
    }
  }
  return out;
}

const SOURCE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const ESM_SYNTAX = /(^|[\n;])\s*(import\s|import\{|export\s|export\{|export\*)/;

function isFile(f: string) {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
}

/** Resolve a relative specifier like Node + TypeScript would ("./x", "./x.js" → "./x.ts", "./dir"). */
export function resolveLocal(fromFile: string, spec: string): string | undefined {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [base];
  const ext = path.extname(base);
  if (['.js', '.mjs', '.cjs', '.jsx'].includes(ext)) {
    const stem = base.slice(0, -ext.length);
    candidates.push(...['.ts', '.tsx', '.mts', '.cts'].map((e) => stem + e));
  }
  candidates.push(...SOURCE_EXTS.map((e) => base + e), ...SOURCE_EXTS.map((e) => path.join(base, 'index' + e)));
  return candidates.find(isFile);
}

/** Transpile one file to CommonJS with sucrase. */
export function transpile(file: string, code: string): string {
  const ext = path.extname(file).toLowerCase();
  const transforms: Array<'typescript' | 'jsx' | 'imports'> = [];
  if (['.ts', '.mts', '.cts', '.tsx'].includes(ext)) transforms.push('typescript');
  if (ext === '.tsx' || ext === '.jsx') transforms.push('jsx');
  transforms.push('imports');
  return transform(code, { transforms, filePath: file, production: true, disableESTransforms: true }).code;
}

/**
 * Pre-transpile a config and every local (relative) module it requires, rewriting relative
 * specifiers to absolute paths so the child process can load TS/ESM sources.
 */
export function collectSources(entry: string, root: string, sources: Record<string, string> = {}): Record<string, string> {
  const rootNorm = path.resolve(root).toLowerCase() + path.sep;
  const queue = [path.resolve(entry)];
  while (queue.length) {
    const file = queue.shift()!;
    if (sources[file] !== undefined) continue;
    const ext = path.extname(file).toLowerCase();
    let code: string;
    try {
      code = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const needs = ['.ts', '.tsx', '.mts', '.cts', '.jsx', '.mjs'].includes(ext) || ESM_SYNTAX.test(code);
    let out = needs ? transpile(file, code) : code;
    out = out.replace(/\brequire\(\s*(['"])(\.{1,2}\/[^'"]*|\.{1,2})\1\s*\)/g, (m, _q, spec: string) => {
      const resolved = resolveLocal(file, spec);
      if (!resolved) return m;
      const lower = resolved.toLowerCase();
      if (lower.startsWith(rootNorm) && !lower.includes(`${path.sep}node_modules${path.sep}`) && !/\.json$/i.test(resolved)) queue.push(resolved);
      return `require(${JSON.stringify(resolved)})`;
    });
    sources[file] = out;
  }
  return sources;
}

interface LoaderResult {
  fatal?: string;
  warnings?: string[];
  results?: Array<{
    configPath: string;
    workspace: string;
    destBasePath: string;
    error?: string;
    generators: Array<{ name: string; description?: string; prompts: PromptInfo[]; dynamicPrompts?: boolean }>;
  }>;
}

export function parseLoaderOutput(stdout: string): LoaderResult | undefined {
  const idx = stdout.lastIndexOf(RESULT_MARKER);
  if (idx < 0) return undefined;
  const line = stdout.slice(idx + RESULT_MARKER.length).split(/\r?\n/)[0];
  try {
    return JSON.parse(line) as LoaderResult;
  } catch {
    return undefined;
  }
}

/** First line(s) of an error stack, trimmed of loader internals. */
function cleanError(msg: string): string {
  const lines = msg.split(/\r?\n/).filter((l) => !/loader\.cjs|node:internal|Module\._load|turbo-console-gen/.test(l));
  return lines.slice(0, 8).join('\n').trim();
}

export interface DiscoverOptions {
  root: string;
  packages: DiscoveryPackage[];
  /** Absolute path where the loader script may be written. */
  loaderPath: string;
  /** Node executable + env (e.g. Electron with ELECTRON_RUN_AS_NODE). */
  node: { command: string; env?: NodeJS.ProcessEnv };
  timeoutMs?: number;
}

export async function discoverGenerators(opts: DiscoverOptions): Promise<DiscoveryResult> {
  const configs = findGeneratorConfigs(opts.root, opts.packages);
  const rel = (f: string) => toPosix(path.relative(opts.root, f));
  const result: DiscoveryResult = { generators: [], errors: [], configs: configs.map((c) => c.configPath), warnings: [] };
  if (!configs.length) return result;

  const sources: Record<string, string> = {};
  const loadable: ConfigLocation[] = [];
  for (const c of configs) {
    try {
      collectSources(c.configPath, opts.root, sources);
      loadable.push(c);
    } catch (e) {
      result.errors.push({ configPath: c.configPath, configRelPath: rel(c.configPath), workspace: c.workspace, message: `Failed to compile: ${e instanceof Error ? e.message : e}` });
    }
  }
  if (!loadable.length) return result;

  fs.mkdirSync(path.dirname(opts.loaderPath), { recursive: true });
  fs.writeFileSync(opts.loaderPath, LOADER_SCRIPT, 'utf8');
  const res = await spawnProcess(opts.node.command, [opts.loaderPath], {
    cwd: opts.root,
    env: opts.node.env,
    input: JSON.stringify({ root: opts.root, configs: loadable, sources }),
    timeoutMs: opts.timeoutMs ?? 45_000,
  });
  const parsed = parseLoaderOutput(res.stdout);
  if (!parsed || parsed.fatal) {
    const detail = parsed?.fatal ?? (res.stderr.trim() || res.stdout.trim() || `exit code ${res.code}`);
    for (const c of loadable) {
      result.errors.push({ configPath: c.configPath, configRelPath: rel(c.configPath), workspace: c.workspace, message: `Could not load generator configs: ${cleanError(detail)}` });
    }
    return result;
  }
  result.warnings = parsed.warnings ?? [];
  const gens: GeneratorInfo[] = [];
  for (const r of parsed.results ?? []) {
    if (r.error) {
      result.errors.push({ configPath: r.configPath, configRelPath: rel(r.configPath), workspace: r.workspace, message: cleanError(r.error) } as ConfigLoadError);
      continue;
    }
    for (const g of r.generators) {
      gens.push({
        id: `${r.workspace}/${g.name}`,
        name: g.name,
        description: g.description,
        workspace: r.workspace,
        configPath: r.configPath,
        configRelPath: rel(r.configPath),
        destBasePath: r.destBasePath,
        prompts: g.prompts ?? [],
        dynamicPrompts: g.dynamicPrompts,
        runName: g.name,
      });
    }
  }
  result.generators = assignRunNames(gens);
  return result;
}

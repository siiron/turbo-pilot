// Turbo CLI wrapper (no vscode import; configuration is passed in).
import fs from 'node:fs';
import path from 'node:path';
import { extractJson, spawnProcess, SpawnOptions, SpawnResult, toCommandLine } from './process';
import { PackageManager } from './types';

export interface TurboInvocation {
  /** Executable, e.g. "C:\\repo\\node_modules\\.bin\\turbo.cmd", "turbo" or "npx". */
  command: string;
  /** Prefix args, e.g. ["-y", "turbo"] when using npx. */
  prefixArgs: string[];
}

/** Command + prefix args to run a one-off package binary with the repo's package manager. */
export function packageManagerExec(pm: PackageManager): TurboInvocation {
  switch (pm) {
    case 'pnpm':
      return { command: 'pnpm', prefixArgs: ['dlx'] };
    case 'yarn':
      return { command: 'yarn', prefixArgs: ['dlx'] };
    case 'bun':
      return { command: 'bunx', prefixArgs: [] };
    default:
      return { command: 'npx', prefixArgs: ['-y'] };
  }
}

/** Install command for adding a dev dependency at the workspace root. */
export function packageManagerInstallArgs(pm: PackageManager, spec: string): { command: string; args: string[] } {
  switch (pm) {
    case 'pnpm':
      return { command: 'pnpm', args: ['add', '-D', '-w', spec] };
    case 'yarn':
      return { command: 'yarn', args: ['add', '-D', '-W', spec] };
    case 'bun':
      return { command: 'bun', args: ['add', '-d', spec] };
    default:
      return { command: 'npm', args: ['install', '-D', spec] };
  }
}

// PATH lookups stat every dir × PATHEXT; memoized per bin + PATH value (cleared by clearCache()).
const onPathCache = new Map<string, boolean>();

function onPath(bin: string): boolean {
  const key = `${bin}\0${process.env.PATH ?? ''}`;
  let hit = onPathCache.get(key);
  if (hit === undefined) onPathCache.set(key, (hit = scanPath(bin)));
  return hit;
}

function scanPath(bin: string): boolean {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD').split(';') : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    for (const ext of exts) {
      if (dir && fs.existsSync(path.join(dir, bin + ext.toLowerCase()))) return true;
      if (dir && fs.existsSync(path.join(dir, bin + ext))) return true;
    }
  }
  return false;
}

export class TurboCli {
  private cachedVersion = new Map<string, string>();

  constructor(
    private readonly getConfiguredPath: () => string,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  /** Resolve how to invoke turbo for a given repo root. */
  resolve(root: string, pm: PackageManager): TurboInvocation {
    const configured = this.getConfiguredPath()?.trim();
    if (configured) return { command: configured, prefixArgs: [] };
    const binDir = path.join(path.resolve(root), 'node_modules', '.bin');
    const local = process.platform === 'win32' ? path.join(binDir, 'turbo.cmd') : path.join(binDir, 'turbo');
    if (fs.existsSync(local)) return { command: local, prefixArgs: [] };
    if (onPath('turbo')) return { command: 'turbo', prefixArgs: [] };
    const exec = packageManagerExec(pm);
    return { command: exec.command, prefixArgs: [...exec.prefixArgs, 'turbo'] };
  }

  /** Full command line string, suitable for a terminal / ShellExecution. */
  commandLine(root: string, pm: PackageManager, args: string[]): string {
    const inv = this.resolve(root, pm);
    return toCommandLine(inv.command, [...inv.prefixArgs, ...args]);
  }

  async exec(root: string, pm: PackageManager, args: string[], opts: Partial<SpawnOptions> = {}): Promise<SpawnResult> {
    const inv = this.resolve(root, pm);
    const full = [...inv.prefixArgs, ...args];
    this.log(`$ ${toCommandLine(inv.command, full)}  (cwd: ${root})`);
    const res = await spawnProcess(inv.command, full, { cwd: root, ...opts });
    if (res.code !== 0) this.log(`exit ${res.code}: ${res.stderr.trim().slice(0, 2000)}`);
    return res;
  }

  /** Run turbo and parse JSON from stdout. Throws with stderr on failure. */
  async json<T = any>(root: string, pm: PackageManager, args: string[], opts: Partial<SpawnOptions> = {}): Promise<T> {
    const res = await this.exec(root, pm, args, opts);
    try {
      return extractJson<T>(res.stdout);
    } catch (e) {
      throw new Error(`turbo ${args.join(' ')} failed (exit ${res.code}): ${(res.stderr || res.stdout).trim().slice(0, 1500)}`);
    }
  }

  async version(root: string, pm: PackageManager): Promise<string | undefined> {
    if (this.cachedVersion.has(root)) return this.cachedVersion.get(root);
    const res = await this.exec(root, pm, ['--version'], { timeoutMs: 60_000 });
    const m = res.stdout.match(/\d+\.\d+\.\d+[\w.-]*/);
    if (m) this.cachedVersion.set(root, m[0]);
    return m?.[0];
  }

  clearCache(): void {
    this.cachedVersion.clear();
    onPathCache.clear();
  }

  /** `turbo run <tasks> --dry=json` — task graph with dependencies, hashes, cache status. */
  dryRun(root: string, pm: PackageManager, tasks: string[], extraArgs: string[] = []): Promise<DryRunJson> {
    return this.json<DryRunJson>(root, pm, ['run', ...tasks, '--dry=json', ...extraArgs], { timeoutMs: 120_000 });
  }

  /** `turbo query <graphql>` */
  async query<T = any>(root: string, pm: PackageManager, query: string, variables?: Record<string, unknown>): Promise<T> {
    const args = ['query', query];
    if (variables) args.push('--variables', JSON.stringify(variables));
    const res = await this.json<{ data?: T; errors?: { message: string }[] }>(root, pm, args, { timeoutMs: 120_000 });
    if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join('\n'));
    return res.data as T;
  }
}

export interface DryRunTask {
  taskId: string;
  task: string;
  package: string;
  hash: string;
  inputs: Record<string, string>;
  hashOfExternalDependencies: string;
  cache: { local: boolean; remote: boolean; status: 'HIT' | 'MISS' | string; source?: string; timeSaved: number };
  command: string;
  cliArguments: string[];
  outputs: string[] | null;
  excludedOutputs: string[] | null;
  logFile: string;
  directory: string;
  dependencies: string[];
  dependents: string[];
  with?: string[];
  resolvedTaskDefinition: Record<string, unknown>;
  expandedOutputs: string[];
  framework: string;
  envMode: string;
  environmentVariables: Record<string, unknown>;
}

export interface DryRunJson {
  id: string;
  version: string;
  turboVersion: string;
  monorepo: boolean;
  globalCacheInputs: Record<string, unknown>;
  packages: string[];
  envMode: string;
  frameworkInference: boolean;
  tasks: DryRunTask[];
  user?: string;
  scm?: { type: string; sha?: string; branch?: string };
}

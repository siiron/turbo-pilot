// Pure graph models shared by the extension host and the graph webview (no vscode / no DOM).
import type { DryRunJson, DryRunTask } from '../../core/turboCli';
import { PackageTask, ROOT_PACKAGE, TurboWorkspace } from '../../core/types';

export type PackageKind = 'app' | 'package' | 'root';

export interface GraphPackageTask {
  name: string;
  /** Defined in turbo.json (runs through turbo) vs. a plain package.json script. */
  inTurboJson: boolean;
  command?: string;
}

export interface GraphPackage {
  name: string;
  /** Relative path with forward slashes ("" for the root). */
  relativePath: string;
  absPath: string;
  packageJsonPath: string;
  /** Parent folder used for "group by folder" (e.g. "apps", "packages"); "" for root. */
  folder: string;
  kind: PackageKind;
  version?: string;
  dependencies: string[];
  dependents: string[];
  tasks: GraphPackageTask[];
}

export interface PackageGraphModel {
  root: string;
  packageManager: string;
  packages: GraphPackage[];
  /** turbo.json task names + every script name, sorted. */
  taskNames: string[];
  /** Names defined in turbo.json (subset of taskNames). */
  turboTaskNames: string[];
}

const APP_FOLDERS = new Set(['apps', 'app', 'applications', 'services', 'sites', 'examples']);

export function packageFolder(relativePath: string): string {
  const i = relativePath.lastIndexOf('/');
  return i < 0 ? '' : relativePath.slice(0, i);
}

export function packageKind(relativePath: string, isRoot: boolean): PackageKind {
  if (isRoot) return 'root';
  const top = relativePath.split('/')[0]?.toLowerCase() ?? '';
  return APP_FOLDERS.has(top) ? 'app' : 'package';
}

export function buildPackageGraphModel(
  ws: TurboWorkspace,
  getTasks: (pkgName: string) => PackageTask[],
): PackageGraphModel {
  const scriptNames = new Set<string>(ws.taskNames);
  const packages: GraphPackage[] = ws.packages.map((p) => {
    Object.keys(p.scripts).forEach((s) => scriptNames.add(s));
    return {
      name: p.name,
      relativePath: p.relativePath,
      absPath: p.absPath,
      packageJsonPath: p.packageJsonPath,
      folder: packageFolder(p.relativePath),
      kind: packageKind(p.relativePath, p.isRoot || p.name === ROOT_PACKAGE),
      version: p.version,
      dependencies: [...p.dependencies],
      dependents: [...p.dependents],
      tasks: getTasks(p.name).map((t) => ({ name: t.taskName, inTurboJson: t.inTurboJson, command: t.command })),
    };
  });
  return {
    root: ws.root,
    packageManager: ws.packageManager,
    packages,
    taskNames: [...scriptNames].sort(),
    turboTaskNames: [...ws.taskNames],
  };
}

// ---------------------------------------------------------------------------------------------
// Task graph (from `turbo run --dry=json`)

export interface GraphTaskEnv {
  specified: string[];
  configured: string[];
  inferred: string[];
  passThrough: string[];
}

export interface GraphTask {
  id: string;
  task: string;
  package: string;
  /** Script command; undefined when the package has no such script (turbo shows <NONEXISTENT>). */
  command?: string;
  hash: string;
  cacheStatus: 'HIT' | 'MISS' | string;
  cacheLocal: boolean;
  cacheRemote: boolean;
  cacheSource?: string;
  timeSaved: number;
  /** Disabled caching (cache: false). */
  cacheDisabled: boolean;
  persistent: boolean;
  interactive: boolean;
  /** Input files (relative to package directory) -> hash. */
  inputs: Record<string, string>;
  outputs: string[];
  expandedOutputs: string[];
  dependsOn: string[];
  dependencies: string[];
  dependents: string[];
  with: string[];
  env: GraphTaskEnv;
  /** Absolute log file path. */
  logFile?: string;
  /** Absolute package directory. */
  directory: string;
  framework?: string;
  envMode?: string;
  resolvedTaskDefinition: Record<string, unknown>;
}

export interface TaskGraphModel {
  tasks: GraphTask[];
  turboVersion?: string;
  /** Packages in scope of the run. */
  packages: string[];
}

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Join a path relative to the repo root (turbo prints OS separators) onto `root`. */
export function joinRoot(root: string, rel: string | undefined): string | undefined {
  if (!rel) return undefined;
  if (/^([a-zA-Z]:[\\/]|\/)/.test(rel)) return rel;
  const sep = root.includes('\\') ? '\\' : '/';
  const cleaned = rel.replace(/[\\/]+/g, sep);
  return root.replace(/[\\/]+$/, '') + (cleaned ? sep + cleaned : '');
}

export function taskFromDryRun(t: DryRunTask, root: string): GraphTask {
  const def = t.resolvedTaskDefinition ?? {};
  const env = (t.environmentVariables ?? {}) as Record<string, any>;
  return {
    id: t.taskId,
    task: t.task,
    package: t.package,
    command: t.command && t.command !== '<NONEXISTENT>' ? t.command : undefined,
    hash: t.hash,
    cacheStatus: t.cache?.status ?? 'MISS',
    cacheLocal: !!t.cache?.local,
    cacheRemote: !!t.cache?.remote,
    cacheSource: t.cache?.source,
    timeSaved: t.cache?.timeSaved ?? 0,
    cacheDisabled: def.cache === false,
    persistent: def.persistent === true,
    interactive: def.interactive === true,
    inputs: t.inputs ?? {},
    outputs: asStrings(t.outputs),
    expandedOutputs: asStrings(t.expandedOutputs),
    dependsOn: asStrings(def.dependsOn),
    dependencies: asStrings(t.dependencies),
    dependents: asStrings(t.dependents),
    with: asStrings(t.with),
    env: {
      specified: asStrings(env.specified?.env),
      configured: asStrings(env.configured),
      inferred: asStrings(env.inferred),
      passThrough: [...asStrings(env.specified?.passThroughEnv), ...asStrings(env.passthrough)],
    },
    logFile: joinRoot(root, t.logFile),
    directory: joinRoot(root, t.directory) ?? root,
    framework: t.framework || undefined,
    envMode: t.envMode,
    resolvedTaskDefinition: def,
  };
}

export function buildTaskGraphModel(dry: DryRunJson, root: string): TaskGraphModel {
  const tasks = (dry.tasks ?? []).map((t) => taskFromDryRun(t, root));
  const ids = new Set(tasks.map((t) => t.id));
  // Drop dangling references so the graph never has edges to unknown nodes.
  for (const t of tasks) {
    t.dependencies = t.dependencies.filter((d) => ids.has(d));
    t.dependents = t.dependents.filter((d) => ids.has(d));
  }
  return { tasks, turboVersion: dry.turboVersion, packages: dry.packages ?? [] };
}

/** `turbo run` args for a dry run of tasks restricted to packages (empty = all). */
export function taskGraphArgs(packages: string[]): string[] {
  return packages.map((p) => `--filter=${p}`);
}

// ---------------------------------------------------------------------------------------------
// Affected packages (`turbo query affectedPackages`)

export interface AffectedPackage {
  name: string;
  path?: string;
  reason: string;
}

export function affectedQuery(base?: string, head?: string): string {
  const args: string[] = [];
  if (base) args.push(`base: ${JSON.stringify(base)}`);
  if (head) args.push(`head: ${JSON.stringify(head)}`);
  const argStr = args.length ? `(${args.join(', ')})` : '';
  return `query { affectedPackages${argStr} { items { name path reason { __typename } } } }`;
}

const REASONS: Record<string, string> = {
  FileChanged: 'Files changed',
  DependencyChanged: 'A dependency changed',
  DependentChanged: 'A dependent changed',
  GlobalDepsChanged: 'Global dependencies changed',
  DefaultGlobalFileChanged: 'Global file changed',
  LockfileChangeDetectionFailed: 'Lockfile change detection failed',
  LockfileChangedWithoutDetails: 'Lockfile changed',
  RootTaskChanged: 'Root task changed',
  GitRefNotFound: 'Git ref not found (all packages assumed changed)',
  ConservativeRootLockfileChanged: 'Root lockfile changed',
  InFilteredDirectory: 'In changed directory',
};

export function describeAffectedReason(typename: string | undefined): string {
  if (!typename) return 'Affected';
  return REASONS[typename] ?? typename.replace(/([a-z])([A-Z])/g, '$1 $2');
}

export function parseAffected(data: any): AffectedPackage[] {
  const items = data?.affectedPackages?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((i: any) => typeof i?.name === 'string')
    .map((i: any) => ({ name: i.name, path: i.path, reason: describeAffectedReason(i.reason?.__typename) }));
}

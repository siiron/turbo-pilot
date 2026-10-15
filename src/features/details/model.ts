// Pure model for the Package Details view (no vscode import; unit tested).
import { findNodeAtLocation, Node as JsonNode, parse as parseJsonc, parseTree } from 'jsonc-parser';
import { getPackageTasks } from '../../core/workspaceLoader';
import { ROOT_PACKAGE, TurboPackage, TurboTaskDefinition, TurboWorkspace } from '../../core/types';
import { packageKind, PackageKind } from '../graph/model';

export type DependsOnKind = 'topological' | 'same' | 'package';

export interface DependsOnRef {
  raw: string;
  kind: DependsOnKind;
  task: string;
  /** Target package for "same" (this package) and "package" (pkg#task) refs. */
  package?: string;
  description: string;
}

export interface DefinitionSource {
  /** "root" = repository turbo.json, "package" = package-level turbo.json. */
  scope: 'root' | 'package';
  file: string;
  key: string;
  /** Zero-based line of the key in `file`, if found. */
  line?: number;
}

export interface DetailsTask {
  name: string;
  taskId: string;
  command?: string;
  inTurboJson: boolean;
  /** Effective definition (root definition merged with the package-level turbo.json). */
  definition?: TurboTaskDefinition;
  sources: DefinitionSource[];
  dependsOn: DependsOnRef[];
  cache: boolean;
  persistent: boolean;
  interactive: boolean;
}

export type DependencyType = 'dependencies' | 'devDependencies' | 'peerDependencies' | 'optionalDependencies';

export interface DependencyRow {
  name: string;
  range: string;
  type: DependencyType;
  internal: boolean;
  /** Relative path of the internal package. */
  relativePath?: string;
}

export interface DependentRow {
  name: string;
  relativePath: string;
  range?: string;
  type?: DependencyType;
}

export interface PackageTurboJsonSummary {
  path: string;
  extends: string[];
  tasks: Array<{ key: string; line?: number; definition: TurboTaskDefinition }>;
  otherKeys: string[];
  error?: string;
}

export interface PackageDetailsModel {
  name: string;
  version?: string;
  description?: string;
  private: boolean;
  isRoot: boolean;
  kind: PackageKind;
  relativePath: string;
  absPath: string;
  packageJsonPath: string;
  rootTurboJsonPath: string;
  packageManager: string;
  root: string;
  tasks: DetailsTask[];
  internalDependencies: DependencyRow[];
  dependents: DependentRow[];
  externalDependencies: DependencyRow[];
  packageTurboJson?: PackageTurboJsonSummary;
  /** Script names that turbo.json does not know about (cannot run through turbo). */
  scriptsOnly: string[];
}

export const TURBO_EXTENDS = '$TURBO_EXTENDS$';
const DEP_TYPES: DependencyType[] = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

export function parseDependsOn(raw: string, pkgName: string): DependsOnRef | undefined {
  if (!raw || raw === TURBO_EXTENDS) return undefined;
  if (raw.startsWith('^')) {
    const task = raw.slice(1);
    return { raw, kind: 'topological', task, description: `"${task}" in all dependencies of this package must finish first` };
  }
  const idx = raw.lastIndexOf('#');
  if (idx > 0 || raw.startsWith('//#')) {
    const pkg = raw.slice(0, idx);
    const task = raw.slice(idx + 1);
    return { raw, kind: 'package', package: pkg, task, description: `"${task}" in ${pkg === ROOT_PACKAGE ? 'the workspace root' : pkg} must finish first` };
  }
  return { raw, kind: 'same', package: pkgName, task: raw, description: `"${raw}" in this package must finish first` };
}

/** Zero-based line number of the property `path` in a JSON(C) document. */
export function lineOfKey(text: string, path: Array<string | number>, tree?: JsonNode): number | undefined {
  const root = tree ?? parseTree(text);
  if (!root) return undefined;
  const node = findNodeAtLocation(root, path);
  const prop = node?.parent?.type === 'property' ? node.parent : node;
  if (!prop) return undefined;
  let line = 0;
  for (let i = 0; i < prop.offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

const ARRAY_FIELDS = ['dependsOn', 'inputs', 'outputs', 'env', 'passThroughEnv', 'with'] as const;

/** Merge a package-level task definition over the root one (turbo "Package Configurations" semantics). */
export function mergeDefinitions(base: TurboTaskDefinition | undefined, override: TurboTaskDefinition | undefined): TurboTaskDefinition | undefined {
  if (!override) return base;
  const out: TurboTaskDefinition = { ...(base ?? {}) };
  for (const [k, v] of Object.entries(override)) {
    if ((ARRAY_FIELDS as readonly string[]).includes(k) && Array.isArray(v)) {
      const rest = v.filter((x) => x !== TURBO_EXTENDS);
      const baseArr = Array.isArray(base?.[k]) ? (base![k] as string[]) : [];
      out[k] = v.includes(TURBO_EXTENDS) ? [...baseArr, ...rest.filter((x) => !baseArr.includes(x))] : rest;
    } else out[k] = v;
  }
  return out;
}

export interface PackageTurboInput {
  path: string;
  text: string;
}

export function summarizePackageTurboJson(input: PackageTurboInput): PackageTurboJsonSummary {
  const errors: { error: number; offset: number }[] = [];
  const json = parseJsonc(input.text, errors as any, { allowTrailingComma: true }) as any;
  if (!json || typeof json !== 'object') return { path: input.path, extends: [], tasks: [], otherKeys: [], error: 'Could not parse this turbo.json.' };
  const tree = parseTree(input.text);
  const taskKey = json.tasks ? 'tasks' : json.pipeline ? 'pipeline' : 'tasks';
  const tasks = Object.entries((json[taskKey] ?? {}) as Record<string, TurboTaskDefinition>).map(([key, definition]) => ({
    key,
    definition: definition ?? {},
    line: lineOfKey(input.text, [taskKey, key], tree),
  }));
  return {
    path: input.path,
    extends: Array.isArray(json.extends) ? json.extends : [],
    tasks,
    otherKeys: Object.keys(json).filter((k) => !['$schema', 'extends', 'tasks', 'pipeline'].includes(k)),
    error: errors.length ? 'turbo.json has syntax errors; showing what could be parsed.' : undefined,
  };
}

export function buildPackageDetails(ws: TurboWorkspace, pkg: TurboPackage, packageJson: any, pkgTurbo?: PackageTurboInput): PackageDetailsModel {
  const rootTree = parseTree(ws.turboJsonText);
  const rootTaskKey = ws.turboJson.tasks ? 'tasks' : ws.turboJson.pipeline ? 'pipeline' : 'tasks';
  const pkgTurboSummary = pkgTurbo ? summarizePackageTurboJson(pkgTurbo) : undefined;
  const pkgDefs = new Map((pkgTurboSummary?.tasks ?? []).map((t) => [t.key, t]));

  const baseTasks = getPackageTasks(ws, pkg);
  const names = new Set(baseTasks.map((t) => t.taskName));
  // Tasks only configured in the package-level turbo.json still show up.
  pkgDefs.forEach((_, k) => names.add(k.includes('#') ? k.slice(k.lastIndexOf('#') + 1) : k));

  const tasks: DetailsTask[] = [...names].sort().map((name) => {
    const base = baseTasks.find((t) => t.taskName === name);
    const sources: DefinitionSource[] = [];
    if (base?.definitionKey) {
      sources.push({ scope: 'root', file: ws.turboJsonPath, key: base.definitionKey, line: lineOfKey(ws.turboJsonText, [rootTaskKey, base.definitionKey], rootTree) });
    }
    const pkgDef = pkgDefs.get(name);
    if (pkgDef && pkgTurbo) sources.push({ scope: 'package', file: pkgTurbo.path, key: name, line: pkgDef.line });
    const definition = mergeDefinitions(base?.definition, pkgDef?.definition);
    const dependsOn = (definition?.dependsOn ?? []).map((d) => parseDependsOn(d, pkg.name)).filter((d): d is DependsOnRef => !!d);
    return {
      name,
      taskId: `${pkg.name}#${name}`,
      command: pkg.scripts[name],
      inTurboJson: !!definition,
      definition,
      sources,
      dependsOn,
      cache: definition?.cache !== false,
      persistent: definition?.persistent === true,
      interactive: definition?.interactive === true,
    };
  });

  const byName = new Map(ws.packages.map((p) => [p.name, p]));
  const rows: DependencyRow[] = [];
  const seen = new Set<string>();
  // Later types win for display order (dependencies first).
  for (const type of DEP_TYPES) {
    const deps = (packageJson?.[type] ?? {}) as Record<string, string>;
    for (const [name, range] of Object.entries(deps)) {
      const key = `${type}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const internal = byName.has(name) && name !== pkg.name;
      rows.push({ name, range: String(range), type, internal, relativePath: internal ? byName.get(name)!.relativePath : undefined });
    }
  }
  const sortRows = (a: DependencyRow, b: DependencyRow) => a.name.localeCompare(b.name) || DEP_TYPES.indexOf(a.type) - DEP_TYPES.indexOf(b.type);

  const dependents: DependentRow[] = pkg.dependents
    .map((n) => byName.get(n))
    .filter((p): p is TurboPackage => !!p)
    .map((p) => {
      const range = p.allDependencies[pkg.name];
      return { name: p.name, relativePath: p.relativePath, range };
    });

  return {
    name: pkg.name,
    version: pkg.version,
    description: typeof packageJson?.description === 'string' ? packageJson.description : undefined,
    private: packageJson?.private === true,
    isRoot: pkg.isRoot,
    kind: packageKind(pkg.relativePath, pkg.isRoot),
    relativePath: pkg.relativePath,
    absPath: pkg.absPath,
    packageJsonPath: pkg.packageJsonPath,
    rootTurboJsonPath: ws.turboJsonPath,
    packageManager: ws.packageManager,
    root: ws.root,
    tasks,
    internalDependencies: rows.filter((r) => r.internal).sort(sortRows),
    dependents,
    externalDependencies: rows.filter((r) => !r.internal).sort(sortRows),
    packageTurboJson: pkgTurboSummary,
    scriptsOnly: tasks.filter((t) => !t.inTurboJson && t.command).map((t) => t.name),
  };
}

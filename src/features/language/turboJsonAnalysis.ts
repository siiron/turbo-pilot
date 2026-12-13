// Pure (vscode-free) analysis of turbo.json / package.json text used by the language features.
// All positions are character offsets into the analysed text.
import { findNodeAtLocation, getLocation, Node as JsonNode, parseTree } from 'jsonc-parser';

const ROOT = '//';

export interface LangPackage {
  name: string;
  relativePath: string;
  packageJsonPath: string;
  isRoot: boolean;
  scripts: Record<string, string>;
  dependencies?: string[];
}

export interface LangModel {
  packages: LangPackage[];
  /** Task keys defined in the root turbo.json ("build", "web#build", ...). */
  rootTaskKeys: string[];
}

/** Which turbo.json is being analysed. */
export interface TurboFileInfo {
  /** True for the root turbo.json, false for a package configuration. */
  isRoot: boolean;
  /** Owning package for package configurations. */
  packageName?: string;
}

export type Severity = 'error' | 'warning' | 'info' | 'hint';

export interface TurboDiagnostic {
  start: number;
  end: number;
  message: string;
  severity: Severity;
  code: DiagnosticCode;
}

export type DiagnosticCode =
  | 'pipeline-key'
  | 'unknown-task'
  | 'unknown-package'
  | 'package-missing-script'
  | 'task-without-script'
  | 'legacy-env-dependency'
  | 'package-task-key'
  | 'missing-extends'
  | 'self-dependency';

export type RefKind = 'key' | 'dependsOn' | 'with' | 'extends';

/** A task reference string found in turbo.json (task key, dependsOn/with entry, extends entry). */
export interface TaskRef {
  kind: RefKind;
  value: string;
  /** Range of the string node including quotes. */
  start: number;
  end: number;
  /** For dependsOn/with entries: the task key that owns the list. */
  ownerKey?: string;
}

export interface ParsedRef {
  /** "^build" */
  topological: boolean;
  /** Explicit package from "pkg#task" ("//" for root tasks). */
  pkg?: string;
  task: string;
  /** turbo 1.x "$ENV" dependency. */
  legacyEnv: boolean;
}

export function parseTaskRef(value: string): ParsedRef {
  if (value.startsWith('$')) return { topological: false, task: value.slice(1), legacyEnv: true };
  const topological = value.startsWith('^');
  const rest = topological ? value.slice(1) : value;
  const idx = rest.indexOf('#', rest.startsWith('//') ? 2 : 0);
  if (idx > 0) return { topological, pkg: rest.slice(0, idx), task: rest.slice(idx + 1), legacyEnv: false };
  return { topological, task: rest, legacyEnv: false };
}

function parseJson(text: string): JsonNode | undefined {
  return parseTree(text, [], { allowTrailingComma: true, disallowComments: false });
}

function tasksNode(root: JsonNode | undefined): JsonNode | undefined {
  if (!root) return undefined;
  const t = findNodeAtLocation(root, ['tasks']);
  if (t?.type === 'object') return t;
  const p = findNodeAtLocation(root, ['pipeline']);
  return p?.type === 'object' ? p : undefined;
}

function properties(obj: JsonNode | undefined): Array<{ key: JsonNode; value?: JsonNode }> {
  if (!obj || obj.type !== 'object' || !obj.children) return [];
  return obj.children
    .filter((c) => c.type === 'property' && c.children?.[0])
    .map((c) => ({ key: c.children![0], value: c.children![1] }));
}

function collectStringArrayRefs(arrayNode: JsonNode | undefined, kind: RefKind, ownerKey?: string): TaskRef[] {
  if (arrayNode?.type !== 'array') return [];
  const refs: TaskRef[] = [];
  for (const item of arrayNode.children ?? []) {
    if (item.type === 'string') {
      refs.push({ kind, value: String(item.value), start: item.offset, end: item.offset + item.length, ...(ownerKey ? { ownerKey } : {}) });
    }
  }
  return refs;
}

function collectTaskPropertyRefs(taskValue: JsonNode | undefined, ownerKey: string): TaskRef[] {
  const refs: TaskRef[] = [];
  for (const prop of properties(taskValue)) {
    const name = prop.key.value;
    if (name === 'dependsOn' || name === 'with') {
      refs.push(...collectStringArrayRefs(prop.value, name, ownerKey));
    }
  }
  return refs;
}

/** All task refs in a turbo.json document. */
export function collectTaskRefs(text: string, root: JsonNode | undefined = parseJson(text)): TaskRef[] {
  const refs: TaskRef[] = [];
  for (const { key, value } of properties(tasksNode(root))) {
    const keyStr = String(key.value);
    refs.push({ kind: 'key', value: keyStr, start: key.offset, end: key.offset + key.length });
    refs.push(...collectTaskPropertyRefs(value, keyStr));
  }
  refs.push(...collectStringArrayRefs(root && findNodeAtLocation(root, ['extends']), 'extends'));
  return refs;
}

export function refAtOffset(text: string, offset: number): TaskRef | undefined {
  return collectTaskRefs(text).find((r) => offset >= r.start && offset <= r.end);
}

/** Packages that have a script named `task`. */
function packagesWithScript(model: LangModel, task: string, includeRoot = true): LangPackage[] {
  return model.packages.filter((p) => (includeRoot || !p.isRoot) && Object.prototype.hasOwnProperty.call(p.scripts, task));
}

function findPackage(model: LangModel, name: string): LangPackage | undefined {
  if (name === ROOT) return model.packages.find((p) => p.isRoot);
  return model.packages.find((p) => p.name === name);
}

function checkPipelineKey(root: JsonNode): TurboDiagnostic | undefined {
  const pipeline = properties(root).find((p) => p.key.value === 'pipeline');
  if (!pipeline) return undefined;
  return {
    start: pipeline.key.offset,
    end: pipeline.key.offset + pipeline.key.length,
    severity: 'warning',
    code: 'pipeline-key',
    message: '"pipeline" was renamed to "tasks" in Turborepo 2.0. Rename it, or run the Migrate UI to upgrade with codemods.',
  };
}

function checkPackageExtends(root: JsonNode, file: TurboFileInfo): TurboDiagnostic | undefined {
  if (file.isRoot) return undefined;
  const ext = properties(root).find((p) => p.key.value === 'extends');
  const values = ext?.value?.type === 'array' ? (ext.value.children ?? []).map((c) => c.value) : [];
  if (values.includes(ROOT)) return undefined;
  const anchor = ext?.key ?? root;
  return {
    start: anchor.offset,
    end: ext ? anchor.offset + anchor.length : anchor.offset + 1,
    severity: 'error',
    code: 'missing-extends',
    message: 'Package configurations must extend the root configuration: "extends": ["//"].',
  };
}

function checkPackageTaskKeyRef(ref: TaskRef, pkgName: string, task: string, model: LangModel, file: TurboFileInfo): TurboDiagnostic | undefined {
  const at = { start: ref.start, end: ref.end };
  if (!file.isRoot) {
    return { ...at, severity: 'error', code: 'package-task-key', message: `Package configurations cannot use "package#task" keys. Use "${task}" instead.` };
  }
  const pkg = findPackage(model, pkgName);
  if (!pkg) {
    return { ...at, severity: 'error', code: 'unknown-package', message: `Unknown package "${pkgName}" in task "${ref.value}".` };
  }
  if (!(task in pkg.scripts)) {
    return {
      ...at,
      severity: 'info',
      code: 'task-without-script',
      message: `Package "${pkg.name}" has no "${task}" script; this task will not run anything.`,
    };
  }
  return undefined;
}

function checkTaskKeyRef(ref: TaskRef, parsed: ParsedRef, model: LangModel, file: TurboFileInfo): TurboDiagnostic | undefined {
  if (parsed.pkg !== undefined) return checkPackageTaskKeyRef(ref, parsed.pkg, parsed.task, model, file);
  const owners = packagesWithScript(model, parsed.task, false).filter((p) => file.isRoot || p.name === file.packageName);
  if (owners.length) return undefined;
  return {
    start: ref.start,
    end: ref.end,
    severity: 'info',
    code: 'task-without-script',
    message: file.isRoot
      ? `No package has a "${parsed.task}" script; this task will not run anything.`
      : `Package "${file.packageName}" has no "${parsed.task}" script.`,
  };
}

function checkExplicitPackageDep(at: { start: number; end: number }, pkgName: string, task: string, model: LangModel): TurboDiagnostic | undefined {
  const pkg = findPackage(model, pkgName);
  if (!pkg) return { ...at, severity: 'error', code: 'unknown-package', message: `Unknown package "${pkgName}".` };
  if (!(task in pkg.scripts)) {
    return { ...at, severity: 'warning', code: 'package-missing-script', message: `Package "${pkg.name}" has no "${task}" script.` };
  }
  return undefined;
}

function isSelfDependency(ref: TaskRef, parsed: ParsedRef): boolean {
  return ref.kind === 'dependsOn' && !parsed.topological && !!ref.ownerKey && parseTaskRef(ref.ownerKey).task === parsed.task;
}

function checkDependencyRef(ref: TaskRef, parsed: ParsedRef, model: LangModel): TurboDiagnostic | undefined {
  const at = { start: ref.start, end: ref.end };
  if (parsed.legacyEnv) {
    return {
      ...at,
      severity: 'warning',
      code: 'legacy-env-dependency',
      message: `"$${parsed.task}" env dependencies in dependsOn were removed in Turborepo 2.0. Move "${parsed.task}" to the task's "env" list.`,
    };
  }
  if (parsed.pkg !== undefined) return checkExplicitPackageDep(at, parsed.pkg, parsed.task, model);
  if (!parsed.task) return undefined;
  if (!packagesWithScript(model, parsed.task, false).length) {
    return { ...at, severity: 'warning', code: 'unknown-task', message: `No package defines a "${parsed.task}" script.` };
  }
  if (isSelfDependency(ref, parsed)) {
    return { ...at, severity: 'error', code: 'self-dependency', message: `Task "${ref.ownerKey}" depends on itself. Did you mean "^${parsed.task}"?` };
  }
  return undefined;
}

/** Diagnostics for a turbo.json document. */
export function analyzeTurboJson(text: string, model: LangModel, file: TurboFileInfo): TurboDiagnostic[] {
  const diags: TurboDiagnostic[] = [];
  const root = parseJson(text);
  if (!root || root.type !== 'object') return diags;

  const pipelineDiag = checkPipelineKey(root);
  if (pipelineDiag) diags.push(pipelineDiag);

  const extendsDiag = checkPackageExtends(root, file);
  if (extendsDiag) diags.push(extendsDiag);

  for (const ref of collectTaskRefs(text, root)) {
    if (ref.kind === 'extends') continue;
    const parsed = parseTaskRef(ref.value);
    const diag = ref.kind === 'key' ? checkTaskKeyRef(ref, parsed, model, file) : checkDependencyRef(ref, parsed, model);
    if (diag) diags.push(diag);
  }
  return diags;
}

// ---------------------------------------------------------------------------------------------
// Completion

export type CompletionKind = 'dependsOn' | 'with' | 'taskKey' | 'inputs' | 'outputs' | 'outputLogs' | 'env' | 'extends' | 'boolean';

export interface CompletionContext {
  kind: CompletionKind;
  /** Range to replace (a whole string literal incl. quotes, or an empty range at the cursor). */
  replaceStart: number;
  replaceEnd: number;
  /** Text typed so far inside the string (without quotes). */
  prefix: string;
  /** True when the cursor is inside an existing string literal. */
  inString: boolean;
  /** Task key that owns the property (dependsOn/with/...). */
  ownerKey?: string;
  /** Existing values in the same array / object (to avoid duplicates). */
  existing: string[];
}

const TASK_LIST_KINDS: Record<string, CompletionKind> = {
  dependsOn: 'dependsOn',
  with: 'with',
  inputs: 'inputs',
  outputs: 'outputs',
  env: 'env',
  passThroughEnv: 'env',
};

const TOP_LEVEL_LIST_KINDS: Record<string, CompletionKind> = {
  globalEnv: 'env',
  globalPassThroughEnv: 'env',
  globalDependencies: 'inputs',
  extends: 'extends',
};

interface CompletionTarget {
  kind: CompletionKind;
  ownerKey?: string;
  existingPath?: Array<string | number>;
}

function existingValuesAt(root: JsonNode | undefined, path: Array<string | number>): string[] {
  const node = root && findNodeAtLocation(root, path);
  if (node?.type === 'array') return (node.children ?? []).filter((c) => c.type === 'string').map((c) => String(c.value));
  if (node?.type === 'object') return properties(node).map((c) => String(c.key.value));
  return [];
}

function resolveTaskPropertyCompletion(ownerKey: string, path: Array<string | number>): CompletionTarget | undefined {
  const prop = path[2];
  if (path.length === 3 && prop === 'outputLogs') return { kind: 'outputLogs', ownerKey };
  if (path.length === 4 && typeof prop === 'string' && typeof path[3] === 'number') {
    const kind = TASK_LIST_KINDS[prop];
    return kind ? { kind, ownerKey, existingPath: path.slice(0, 3) } : undefined;
  }
  return undefined;
}

function resolveTaskCompletion(path: Array<string | number>, isAtPropertyKey: boolean): CompletionTarget | undefined {
  const top = path[0];
  if (top !== 'tasks' && top !== 'pipeline') return undefined;
  if (path.length === 2) return isAtPropertyKey ? { kind: 'taskKey', existingPath: [top] } : undefined;
  if (isAtPropertyKey || typeof path[1] !== 'string') return undefined;
  return resolveTaskPropertyCompletion(path[1], path);
}

function resolveTopLevelCompletion(path: Array<string | number>): CompletionTarget | undefined {
  if (path.length !== 2 || typeof path[0] !== 'string' || typeof path[1] !== 'number') return undefined;
  const kind = TOP_LEVEL_LIST_KINDS[path[0]];
  return kind ? { kind, existingPath: [path[0]] } : undefined;
}

export function getCompletionContext(text: string, offset: number): CompletionContext | undefined {
  const loc = getLocation(text, offset);
  const target = resolveTaskCompletion(loc.path, loc.isAtPropertyKey) ?? resolveTopLevelCompletion(loc.path);
  if (!target) return undefined;

  const prev = loc.previousNode;
  const inString = !!prev && prev.type === 'string' && offset > prev.offset && offset <= prev.offset + prev.length;
  const replaceStart = inString ? prev.offset : offset;
  const replaceEnd = inString ? prev.offset + prev.length : offset;
  const prefix = inString ? text.slice(prev.offset + 1, offset) : '';
  const existing = target.existingPath ? existingValuesAt(parseJson(text), target.existingPath) : [];
  return {
    kind: target.kind,
    replaceStart,
    replaceEnd,
    prefix,
    inString,
    ...(target.ownerKey ? { ownerKey: target.ownerKey } : {}),
    existing,
  };
}

export interface CompletionCandidate {
  label: string;
  /** Raw value (without quotes) to insert. */
  value: string;
  detail?: string;
  documentation?: string;
  kind: 'task' | 'package' | 'value' | 'env' | 'snippet';
  sortText?: string;
}

/** All task names known from scripts (+ root turbo.json keys). */
function allTaskNames(model: LangModel): string[] {
  const names = new Set<string>();
  for (const p of model.packages) Object.keys(p.scripts).forEach((s) => names.add(s));
  for (const k of model.rootTaskKeys) names.add(parseTaskRef(k).task);
  return [...names].sort();
}

function scriptSummary(model: LangModel, task: string): string {
  const pkgs = packagesWithScript(model, task);
  if (!pkgs.length) return 'No package has this script';
  const names = pkgs.map((p) => (p.isRoot ? '// (root)' : p.name));
  return `Script in ${pkgs.length} package${pkgs.length === 1 ? '' : 's'}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? ', …' : ''}`;
}

const OUTPUT_LOGS_VALUES: Array<[string, string]> = [
  ['full', 'Displays all logs (default).'],
  ['hash-only', 'Only show the hashes of the tasks.'],
  ['new-only', 'Only show logs from cache misses.'],
  ['errors-only', 'Only show logs from task failures.'],
  ['none', 'Hides all task logs.'],
];

function packageScriptCandidates(
  model: LangModel,
  docFor: (pkg: LangPackage, script: string) => string,
  sortGroupFor: (pkg: LangPackage) => string,
): CompletionCandidate[] {
  const out: CompletionCandidate[] = [];
  for (const pkg of model.packages) {
    const prefix = pkg.isRoot ? ROOT : pkg.name;
    const group = sortGroupFor(pkg);
    for (const script of Object.keys(pkg.scripts)) {
      const id = `${prefix}#${script}`;
      out.push({ label: id, value: id, kind: 'package', detail: pkg.scripts[script], documentation: docFor(pkg, script), sortText: `${group}_${id}` });
    }
  }
  return out;
}

function dependsOnCandidates(kind: 'dependsOn' | 'with', model: LangModel): CompletionCandidate[] {
  const out: CompletionCandidate[] = [];
  for (const task of allTaskNames(model)) {
    const summary = scriptSummary(model, task);
    if (kind === 'dependsOn') {
      out.push({
        label: `^${task}`,
        value: `^${task}`,
        kind: 'task',
        detail: `${task} in dependencies first`,
        documentation: `Run \`${task}\` in all workspace dependencies of the package before this task.\n\n${summary}`,
        sortText: `0_${task}`,
      });
    }
    out.push({
      label: task,
      value: task,
      kind: 'task',
      detail: kind === 'dependsOn' ? `${task} in the same package first` : `run ${task} alongside`,
      documentation: summary,
      sortText: `1_${task}`,
    });
  }
  out.push(
    ...packageScriptCandidates(
      model,
      (pkg, script) => (pkg.isRoot ? `Root task \`${script}\`` : `\`${script}\` in package \`${pkg.name}\` (${pkg.relativePath})`),
      () => '2',
    ),
  );
  return out;
}

function taskKeyCandidates(model: LangModel, file: TurboFileInfo): CompletionCandidate[] {
  const scope = file.isRoot ? model.packages : model.packages.filter((p) => p.name === file.packageName);
  const plain = new Set<string>();
  for (const pkg of scope) {
    if (!pkg.isRoot) Object.keys(pkg.scripts).forEach((s) => plain.add(s));
  }
  if (!file.isRoot) {
    for (const task of allTaskNames(model)) plain.add(task);
  }
  const out: CompletionCandidate[] = [...plain].sort().map((task) => ({
    label: task,
    value: task,
    kind: 'task',
    detail: scriptSummary(model, task),
    sortText: `0_${task}`,
  }));
  if (file.isRoot) {
    out.push(
      ...packageScriptCandidates(
        model,
        (pkg, script) => (pkg.isRoot ? 'Root task (runs the root package.json script)' : `Package-specific configuration for \`${script}\` in \`${pkg.name}\``),
        (pkg) => (pkg.isRoot ? '1' : '2'),
      ),
    );
  }
  return out;
}

const INPUT_GLOBS = ['src/**', '!**/*.test.*', '!**/*.md', 'tsconfig.json', 'package.json'];
const OUTPUT_GLOBS = ['dist/**', 'build/**', '.next/**', '!.next/cache/**', 'coverage/**', 'storybook-static/**', '$TURBO_ROOT$/'];
const ENV_PATTERNS = ['NEXT_PUBLIC_*', 'VITE_*', 'NODE_ENV', 'CI', '!'];

function inputCandidates(): CompletionCandidate[] {
  return [
    { label: '$TURBO_DEFAULT$', value: '$TURBO_DEFAULT$', kind: 'value', detail: 'Default inputs', documentation: "Include Turborepo's default inputs (all git-tracked files in the package) and then add or exclude globs.", sortText: '0' },
    { label: '$TURBO_ROOT$/', value: '$TURBO_ROOT$/', kind: 'value', detail: 'Repository root', documentation: 'Reference a file relative to the repository root, e.g. `$TURBO_ROOT$/tsconfig.base.json`.', sortText: '1' },
    ...INPUT_GLOBS.map((g): CompletionCandidate => ({ label: g, value: g, kind: 'value', sortText: `2_${g}` })),
  ];
}

function outputCandidates(): CompletionCandidate[] {
  return OUTPUT_GLOBS.map((g): CompletionCandidate => ({ label: g, value: g, kind: 'value', sortText: `0_${g}` }));
}

function outputLogCandidates(): CompletionCandidate[] {
  return OUTPUT_LOGS_VALUES.map(([v, d]): CompletionCandidate => ({ label: v, value: v, kind: 'value', documentation: d }));
}

function envCandidates(env: string[]): CompletionCandidate[] {
  return [
    ...ENV_PATTERNS.map((pattern): CompletionCandidate => ({ label: pattern, value: pattern, kind: 'env', sortText: `0_${pattern}` })),
    ...env.filter((name) => /^[A-Z_][A-Z0-9_]*$/.test(name)).map((name): CompletionCandidate => ({ label: name, value: name, kind: 'env', sortText: `1_${name}` })),
  ];
}

function extendsCandidates(): CompletionCandidate[] {
  return [{ label: ROOT, value: ROOT, kind: 'value', detail: 'Root turbo.json', documentation: 'Extend the root turbo.json (required for package configurations).' }];
}

function rawCompletionCandidates(kind: CompletionKind, model: LangModel, file: TurboFileInfo, env: string[]): CompletionCandidate[] {
  switch (kind) {
    case 'dependsOn':
    case 'with':
      return dependsOnCandidates(kind, model);
    case 'taskKey':
      return taskKeyCandidates(model, file);
    case 'inputs':
      return inputCandidates();
    case 'outputs':
      return outputCandidates();
    case 'outputLogs':
      return outputLogCandidates();
    case 'env':
      return envCandidates(env);
    case 'extends':
      return extendsCandidates();
    default:
      return [];
  }
}

export function completionCandidates(ctx: CompletionContext, model: LangModel, file: TurboFileInfo, env: string[] = []): CompletionCandidate[] {
  const existing = new Set(ctx.existing);
  const unique = rawCompletionCandidates(ctx.kind, model, file, env).filter((c) => !existing.has(c.value));
  const prefix = ctx.prefix.toLowerCase();
  return prefix ? unique.filter((c) => c.value.toLowerCase().includes(prefix) || c.label.toLowerCase().includes(prefix)) : unique;
}

// ---------------------------------------------------------------------------------------------
// Hover / definition helpers

export interface RefTarget {
  pkg: LangPackage;
  script: string;
  command?: string;
}

/**
 * Packages/scripts a task ref points at. For a dependsOn entry inside a package config only the
 * package itself is relevant for non-topological refs; for the root config all packages.
 */
export function resolveRefTargets(model: LangModel, ref: TaskRef, file: TurboFileInfo): RefTarget[] {
  if (ref.kind === 'extends') return [];
  const parsed = parseTaskRef(ref.value);
  if (parsed.legacyEnv) return [];
  if (parsed.pkg !== undefined) {
    const pkg = findPackage(model, parsed.pkg);
    return pkg && parsed.task in pkg.scripts ? [{ pkg, script: parsed.task, command: pkg.scripts[parsed.task] }] : [];
  }
  let pkgs = packagesWithScript(model, parsed.task, false);
  if (!file.isRoot && file.packageName) {
    const self = model.packages.find((p) => p.name === file.packageName);
    if (parsed.topological && self) {
      const deps = new Set(self.dependencies ?? []);
      pkgs = pkgs.filter((p) => deps.has(p.name));
    } else if (!parsed.topological) {
      pkgs = pkgs.filter((p) => p.name === file.packageName);
    }
  }
  return pkgs.map((pkg) => ({ pkg, script: parsed.task, command: pkg.scripts[parsed.task] }));
}

export function describeRef(ref: TaskRef): string {
  const p = parseTaskRef(ref.value);
  if (ref.kind === 'extends') return ref.value === ROOT ? 'Extends the root `turbo.json`.' : `Extends \`${ref.value}\`.`;
  if (p.legacyEnv) return `Legacy environment variable dependency on \`${p.task}\` (turbo 1.x).`;
  if (ref.kind === 'key') {
    if (p.pkg === ROOT) return `Root task \`${p.task}\`: runs the \`${p.task}\` script of the root package.json.`;
    if (p.pkg) return `Package-specific configuration of \`${p.task}\` for package \`${p.pkg}\` (overrides the generic \`${p.task}\` definition).`;
    return `Task \`${p.task}\`: applies to every package that has a \`${p.task}\` script.`;
  }
  const verb = ref.kind === 'with' ? 'Runs alongside' : 'Must complete first';
  if (p.pkg === ROOT) return `${verb}: the root task \`${p.task}\`.`;
  if (p.pkg) return `${verb}: \`${p.task}\` in package \`${p.pkg}\`.`;
  if (p.topological) return `${verb}: \`${p.task}\` in all **dependencies** of the package (topological \`^\`).`;
  return `${verb}: \`${p.task}\` in the **same package**.`;
}

/** Location of a script key in a package.json text. */
export function findScriptRange(pkgJsonText: string, script: string): { start: number; end: number } | undefined {
  const root = parseJson(pkgJsonText);
  const scripts = root && findNodeAtLocation(root, ['scripts']);
  const prop = properties(scripts).find((p) => p.key.value === script);
  return prop ? { start: prop.key.offset, end: prop.key.offset + prop.key.length } : undefined;
}

/** Script key at an offset in a package.json text (key only). */
export function scriptAtOffset(pkgJsonText: string, offset: number): { name: string; command: string; start: number; end: number } | undefined {
  const root = parseJson(pkgJsonText);
  const scripts = root && findNodeAtLocation(root, ['scripts']);
  for (const p of properties(scripts)) {
    if (offset >= p.key.offset && offset <= p.key.offset + p.key.length) {
      return { name: String(p.key.value), command: String(p.value?.value ?? ''), start: p.key.offset, end: p.key.offset + p.key.length };
    }
  }
  return undefined;
}

/** Location of a task key in turbo.json text. */
export function findTaskKeyRange(turboText: string, key: string): { start: number; end: number } | undefined {
  const root = parseJson(turboText);
  const prop = properties(tasksNode(root)).find((p) => p.key.value === key);
  return prop ? { start: prop.key.offset, end: prop.key.offset + prop.key.length } : undefined;
}

/** The task definition object (as JSON value) for a key, if present. */
export function taskDefinition(turboText: string, key: string): Record<string, unknown> | undefined {
  const root = parseJson(turboText);
  const prop = properties(tasksNode(root)).find((p) => p.key.value === key);
  if (!prop?.value) return undefined;
  try {
    return JSON.parse(JSON.stringify(nodeValue(prop.value)));
  } catch {
    return undefined;
  }
}

function nodeValue(n: JsonNode): unknown {
  switch (n.type) {
    case 'object': {
      const o: Record<string, unknown> = {};
      for (const p of properties(n)) o[String(p.key.value)] = p.value ? nodeValue(p.value) : null;
      return o;
    }
    case 'array':
      return (n.children ?? []).map(nodeValue);
    default:
      return n.value;
  }
}

/** Range of the "pipeline" key (for the rename quick fix). */
export function pipelineKeyRange(text: string): { start: number; end: number } | undefined {
  const root = parseJson(text);
  const p = properties(root).find((x) => x.key.value === 'pipeline');
  return p ? { start: p.key.offset, end: p.key.offset + p.key.length } : undefined;
}

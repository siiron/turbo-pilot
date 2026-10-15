// Pure (vscode-free) analysis of turbo.json / package.json text used by the language features.
// All positions are character offsets into the analysed text.
import { findNodeAtLocation, getLocation, Node as JsonNode, parseTree } from 'jsonc-parser';

export const ROOT = '//';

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

export function parseJson(text: string): JsonNode | undefined {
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

/** All task refs in a turbo.json document. */
export function collectTaskRefs(text: string, root: JsonNode | undefined = parseJson(text)): TaskRef[] {
  const refs: TaskRef[] = [];
  const tasks = tasksNode(root);
  for (const { key, value } of properties(tasks)) {
    const keyStr = String(key.value);
    refs.push({ kind: 'key', value: keyStr, start: key.offset, end: key.offset + key.length });
    for (const prop of properties(value)) {
      const name = prop.key.value;
      if ((name === 'dependsOn' || name === 'with') && prop.value?.type === 'array') {
        for (const item of prop.value.children ?? []) {
          if (item.type === 'string') {
            refs.push({ kind: name, value: String(item.value), start: item.offset, end: item.offset + item.length, ownerKey: keyStr });
          }
        }
      }
    }
  }
  const ext = root && findNodeAtLocation(root, ['extends']);
  if (ext?.type === 'array') {
    for (const item of ext.children ?? []) {
      if (item.type === 'string') refs.push({ kind: 'extends', value: String(item.value), start: item.offset, end: item.offset + item.length });
    }
  }
  return refs;
}

export function refAtOffset(text: string, offset: number): TaskRef | undefined {
  return collectTaskRefs(text).find((r) => offset >= r.start && offset <= r.end);
}

/** Packages that have a script named `task`. */
export function packagesWithScript(model: LangModel, task: string, includeRoot = true): LangPackage[] {
  return model.packages.filter((p) => (includeRoot || !p.isRoot) && Object.prototype.hasOwnProperty.call(p.scripts, task));
}

export function findPackage(model: LangModel, name: string): LangPackage | undefined {
  if (name === ROOT) return model.packages.find((p) => p.isRoot);
  return model.packages.find((p) => p.name === name);
}

/** Diagnostics for a turbo.json document. */
export function analyzeTurboJson(text: string, model: LangModel, file: TurboFileInfo): TurboDiagnostic[] {
  const diags: TurboDiagnostic[] = [];
  const root = parseJson(text);
  if (!root || root.type !== 'object') return diags;

  const pipeline = properties(root).find((p) => p.key.value === 'pipeline');
  if (pipeline) {
    diags.push({
      start: pipeline.key.offset,
      end: pipeline.key.offset + pipeline.key.length,
      severity: 'warning',
      code: 'pipeline-key',
      message: '"pipeline" was renamed to "tasks" in Turborepo 2.0. Rename it, or run the Migrate UI to upgrade with codemods.',
    });
  }

  if (!file.isRoot) {
    const ext = properties(root).find((p) => p.key.value === 'extends');
    const values = ext?.value?.type === 'array' ? (ext.value.children ?? []).map((c) => c.value) : [];
    if (!values.includes(ROOT)) {
      const anchor = ext?.key ?? root;
      diags.push({
        start: anchor.offset,
        end: ext ? anchor.offset + anchor.length : anchor.offset + 1,
        severity: 'error',
        code: 'missing-extends',
        message: 'Package configurations must extend the root configuration: "extends": ["//"].',
      });
    }
  }

  const refs = collectTaskRefs(text, root);
  for (const ref of refs) {
    if (ref.kind === 'extends') continue;
    const parsed = parseTaskRef(ref.value);
    const at = { start: ref.start, end: ref.end };

    if (ref.kind === 'key') {
      if (parsed.pkg !== undefined) {
        if (!file.isRoot) {
          diags.push({ ...at, severity: 'error', code: 'package-task-key', message: `Package configurations cannot use "package#task" keys. Use "${parsed.task}" instead.` });
          continue;
        }
        const pkg = findPackage(model, parsed.pkg);
        if (!pkg) {
          diags.push({ ...at, severity: 'error', code: 'unknown-package', message: `Unknown package "${parsed.pkg}" in task "${ref.value}".` });
        } else if (!(parsed.task in pkg.scripts)) {
          diags.push({
            ...at,
            severity: 'info',
            code: 'task-without-script',
            message: `Package "${pkg.name}" has no "${parsed.task}" script; this task will not run anything.`,
          });
        }
      } else {
        const owners = packagesWithScript(model, parsed.task, false).filter((p) => file.isRoot || p.name === file.packageName);
        if (!owners.length) {
          diags.push({
            ...at,
            severity: 'info',
            code: 'task-without-script',
            message: file.isRoot
              ? `No package has a "${parsed.task}" script; this task will not run anything.`
              : `Package "${file.packageName}" has no "${parsed.task}" script.`,
          });
        }
      }
      continue;
    }

    // dependsOn / with entries
    if (parsed.legacyEnv) {
      diags.push({
        ...at,
        severity: 'warning',
        code: 'legacy-env-dependency',
        message: `"$${parsed.task}" env dependencies in dependsOn were removed in Turborepo 2.0. Move "${parsed.task}" to the task's "env" list.`,
      });
      continue;
    }
    if (parsed.pkg !== undefined) {
      const pkg = findPackage(model, parsed.pkg);
      if (!pkg) {
        diags.push({ ...at, severity: 'error', code: 'unknown-package', message: `Unknown package "${parsed.pkg}".` });
      } else if (!(parsed.task in pkg.scripts)) {
        diags.push({
          ...at,
          severity: 'warning',
          code: 'package-missing-script',
          message: `Package "${pkg.name}" has no "${parsed.task}" script.`,
        });
      }
      continue;
    }
    if (!parsed.task) continue;
    if (!packagesWithScript(model, parsed.task, false).length) {
      diags.push({ ...at, severity: 'warning', code: 'unknown-task', message: `No package defines a "${parsed.task}" script.` });
      continue;
    }
    if (ref.kind === 'dependsOn' && !parsed.topological && ref.ownerKey && parseTaskRef(ref.ownerKey).task === parsed.task) {
      diags.push({ ...at, severity: 'error', code: 'self-dependency', message: `Task "${ref.ownerKey}" depends on itself. Did you mean "^${parsed.task}"?` });
    }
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

const ENV_PROPS = new Set(['env', 'passThroughEnv']);
const GLOBAL_ENV_PROPS = new Set(['globalEnv', 'globalPassThroughEnv']);

export function getCompletionContext(text: string, offset: number): CompletionContext | undefined {
  const loc = getLocation(text, offset);
  const path = loc.path;
  const prev = loc.previousNode;
  const inString = !!prev && prev.type === 'string' && offset > prev.offset && offset <= prev.offset + prev.length;
  const replaceStart = inString ? prev!.offset : offset;
  const replaceEnd = inString ? prev!.offset + prev!.length : offset;
  const prefix = inString ? text.slice(prev!.offset + 1, offset) : '';
  const root = parseJson(text);
  const existingAt = (p: (string | number)[]) => {
    const node = root && findNodeAtLocation(root, p);
    if (node?.type === 'array') return (node.children ?? []).filter((c) => c.type === 'string').map((c) => String(c.value));
    if (node?.type === 'object') return properties(node).map((c) => String(c.key.value));
    return [];
  };
  const base = { replaceStart, replaceEnd, prefix, inString };

  const top = path[0];
  if ((top === 'tasks' || top === 'pipeline') && path.length === 2 && loc.isAtPropertyKey) {
    return { ...base, kind: 'taskKey', existing: existingAt([top]) };
  }
  if ((top === 'tasks' || top === 'pipeline') && path.length >= 3 && typeof path[1] === 'string') {
    const ownerKey = path[1];
    const prop = path[2];
    if (loc.isAtPropertyKey) return undefined;
    if (path.length === 4 && typeof path[3] === 'number') {
      const listPath = path.slice(0, 3);
      if (prop === 'dependsOn' || prop === 'with') return { ...base, kind: prop, ownerKey, existing: existingAt(listPath) };
      if (prop === 'inputs' || prop === 'outputs') return { ...base, kind: prop, ownerKey, existing: existingAt(listPath) };
      if (typeof prop === 'string' && ENV_PROPS.has(prop)) return { ...base, kind: 'env', ownerKey, existing: existingAt(listPath) };
    }
    if (path.length === 3 && prop === 'outputLogs') return { ...base, kind: 'outputLogs', ownerKey, existing: [] };
    return undefined;
  }
  if (path.length === 2 && typeof top === 'string' && GLOBAL_ENV_PROPS.has(top) && typeof path[1] === 'number') {
    return { ...base, kind: 'env', existing: existingAt([top]) };
  }
  if (path.length === 2 && top === 'globalDependencies' && typeof path[1] === 'number') {
    return { ...base, kind: 'inputs', existing: existingAt([top]) };
  }
  if (path.length === 2 && top === 'extends' && typeof path[1] === 'number') {
    return { ...base, kind: 'extends', existing: existingAt([top]) };
  }
  return undefined;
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
export function allTaskNames(model: LangModel): string[] {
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

export const OUTPUT_LOGS_VALUES: Array<[string, string]> = [
  ['full', 'Displays all logs (default).'],
  ['hash-only', 'Only show the hashes of the tasks.'],
  ['new-only', 'Only show logs from cache misses.'],
  ['errors-only', 'Only show logs from task failures.'],
  ['none', 'Hides all task logs.'],
];

export function completionCandidates(ctx: CompletionContext, model: LangModel, file: TurboFileInfo, env: string[] = []): CompletionCandidate[] {
  const out: CompletionCandidate[] = [];
  const existing = new Set(ctx.existing);
  const add = (c: CompletionCandidate) => {
    if (!existing.has(c.value)) out.push(c);
  };
  const tasks = allTaskNames(model);

  switch (ctx.kind) {
    case 'dependsOn':
    case 'with': {
      for (const t of tasks) {
        const summary = scriptSummary(model, t);
        if (ctx.kind === 'dependsOn') {
          add({ label: `^${t}`, value: `^${t}`, kind: 'task', detail: `${t} in dependencies first`, documentation: `Run \`${t}\` in all workspace dependencies of the package before this task.\n\n${summary}`, sortText: `0_${t}` });
        }
        add({ label: t, value: t, kind: 'task', detail: ctx.kind === 'dependsOn' ? `${t} in the same package first` : `run ${t} alongside`, documentation: summary, sortText: `1_${t}` });
      }
      for (const p of model.packages) {
        for (const s of Object.keys(p.scripts)) {
          const id = `${p.isRoot ? ROOT : p.name}#${s}`;
          add({ label: id, value: id, kind: 'package', detail: p.scripts[s], documentation: p.isRoot ? `Root task \`${s}\`` : `\`${s}\` in package \`${p.name}\` (${p.relativePath})`, sortText: `2_${id}` });
        }
      }
      break;
    }
    case 'taskKey': {
      const scope = file.isRoot ? model.packages : model.packages.filter((p) => p.name === file.packageName);
      const plain = new Set<string>();
      for (const p of scope) Object.keys(p.scripts).forEach((s) => !p.isRoot && plain.add(s));
      if (!file.isRoot) for (const t of tasks) plain.add(t);
      for (const t of [...plain].sort()) add({ label: t, value: t, kind: 'task', detail: scriptSummary(model, t), sortText: `0_${t}` });
      if (file.isRoot) {
        for (const p of model.packages) {
          for (const s of Object.keys(p.scripts)) {
            const id = `${p.isRoot ? ROOT : p.name}#${s}`;
            add({ label: id, value: id, kind: 'package', detail: p.scripts[s], documentation: p.isRoot ? 'Root task (runs the root package.json script)' : `Package-specific configuration for \`${s}\` in \`${p.name}\``, sortText: `${p.isRoot ? 1 : 2}_${id}` });
          }
        }
      }
      break;
    }
    case 'inputs':
      add({ label: '$TURBO_DEFAULT$', value: '$TURBO_DEFAULT$', kind: 'value', detail: 'Default inputs', documentation: "Include Turborepo's default inputs (all git-tracked files in the package) and then add or exclude globs.", sortText: '0' });
      add({ label: '$TURBO_ROOT$/', value: '$TURBO_ROOT$/', kind: 'value', detail: 'Repository root', documentation: 'Reference a file relative to the repository root, e.g. `$TURBO_ROOT$/tsconfig.base.json`.', sortText: '1' });
      for (const g of ['src/**', '!**/*.test.*', '!**/*.md', 'tsconfig.json', 'package.json']) add({ label: g, value: g, kind: 'value', sortText: `2_${g}` });
      break;
    case 'outputs':
      for (const g of ['dist/**', 'build/**', '.next/**', '!.next/cache/**', 'coverage/**', 'storybook-static/**', '$TURBO_ROOT$/']) add({ label: g, value: g, kind: 'value', sortText: `0_${g}` });
      break;
    case 'outputLogs':
      for (const [v, d] of OUTPUT_LOGS_VALUES) add({ label: v, value: v, kind: 'value', documentation: d });
      break;
    case 'env': {
      for (const pattern of ['NEXT_PUBLIC_*', 'VITE_*', 'NODE_ENV', 'CI', '!']) add({ label: pattern, value: pattern, kind: 'env', sortText: `0_${pattern}` });
      for (const name of env) if (/^[A-Z_][A-Z0-9_]*$/.test(name)) add({ label: name, value: name, kind: 'env', sortText: `1_${name}` });
      break;
    }
    case 'extends':
      add({ label: ROOT, value: ROOT, kind: 'value', detail: 'Root turbo.json', documentation: 'Extend the root turbo.json (required for package configurations).' });
      break;
    default:
      break;
  }
  const prefix = ctx.prefix.toLowerCase();
  return prefix ? out.filter((c) => c.value.toLowerCase().includes(prefix) || c.label.toLowerCase().includes(prefix)) : out;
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

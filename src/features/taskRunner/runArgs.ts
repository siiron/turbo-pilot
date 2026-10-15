// Pure argument building for `turbo run` / `turbo watch` (no vscode / node imports, so it is
// shared by the extension host, the Run Options webview bundle and unit tests).

export type PackageManagerName = 'npm' | 'pnpm' | 'yarn' | 'bun';

export const ROOT = '//';

// ---------------------------------------------------------------------------------------------
// Flag catalog (`turbo run --help`, turbo 2.x)
// ---------------------------------------------------------------------------------------------

export type FlagSection = 'common' | 'caching' | 'output' | 'advanced';

export type FlagType =
  /** Presence flag: `--only`. */
  | 'boolean'
  /** `--flag=<value>` free text. */
  | 'string'
  /** `--flag=<n>`. */
  | 'number'
  /** `--flag=<one of choices>`. */
  | 'enum'
  /** Flag with an optional value: `--graph` or `--graph=out.html`. */
  | 'optional';

export interface FlagSpec {
  /** Long flag name without dashes, e.g. "output-logs". Also the key in {@link RunOptions.flags}. */
  name: string;
  type: FlagType;
  section: FlagSection;
  description: string;
  choices?: string[];
  /** Value turbo uses when the flag is omitted (shown as hint only). */
  defaultValue?: string;
  placeholder?: string;
  /** Datalist suggestions for string flags. */
  suggestions?: string[];
  deprecated?: boolean;
  /** Global turbo flag (not specific to `run`). */
  global?: boolean;
  /** Also accepted by `turbo watch`. */
  watch?: boolean;
  /** Not meaningful in a `--dry=json` invocation (dropped for dry runs). */
  skipInDryRun?: boolean;
}

/** Value of a flag in {@link RunOptions.flags}: `true` = present (boolean / optional without value). */
export type FlagValue = boolean | string | number;

export const SECTION_TITLES: Record<FlagSection, string> = {
  common: 'Common',
  caching: 'Caching',
  output: 'Output & Logging',
  advanced: 'Advanced',
};

export const RUN_FLAGS: FlagSpec[] = [
  // Common
  { name: 'force', type: 'boolean', section: 'common', description: 'Ignore the existing cache (to force execution). Equivalent to --cache=local:w,remote:w.' },
  {
    name: 'continue',
    type: 'enum',
    section: 'common',
    choices: ['never', 'dependencies-successful', 'always'],
    defaultValue: 'never',
    watch: true,
    description: 'How task execution proceeds when an error occurs: "never" cancels all tasks, "dependencies-successful" continues tasks whose dependencies succeeded, "always" continues everything.',
  },
  {
    name: 'concurrency',
    type: 'string',
    section: 'common',
    placeholder: '10 or 50%',
    suggestions: ['1', '2', '4', '8', '50%', '100%'],
    defaultValue: '10',
    watch: true,
    description: 'Limit the concurrency of task execution (number or percentage of CPUs). Use 1 for serial execution.',
  },
  { name: 'only', type: 'boolean', section: 'common', watch: true, description: 'Only execute the tasks specified, do not execute parent tasks (dependsOn).' },
  {
    name: 'output-logs',
    type: 'enum',
    section: 'common',
    choices: ['full', 'hash-only', 'new-only', 'errors-only', 'none'],
    defaultValue: 'full',
    watch: true,
    description: 'Type of process output logging: full output, only task hashes, only new output (hashes for cached tasks), only errors, or none.',
  },
  {
    name: 'ui',
    type: 'enum',
    section: 'common',
    choices: ['stream', 'tui'],
    global: true,
    watch: true,
    skipInDryRun: true,
    description: 'Use the streaming UI or the interactive terminal UI (defaults to the turboConsole.uiMode setting).',
  },
  { name: 'summarize', type: 'boolean', section: 'common', skipInDryRun: true, description: 'Generate a JSON summary of the run in .turbo/runs.' },
  {
    name: 'env-mode',
    type: 'enum',
    section: 'common',
    choices: ['strict', 'loose'],
    defaultValue: 'strict',
    watch: true,
    description: 'Environment variable mode: "loose" passes the entire environment, "strict" only the allowlist from turbo.json.',
  },

  // Caching
  { name: 'no-cache', type: 'boolean', section: 'caching', description: 'Avoid saving task results to the cache (useful for dev/watch tasks). Equivalent to --cache=local:r,remote:r.' },
  {
    name: 'cache',
    type: 'string',
    section: 'caching',
    placeholder: 'local:rw,remote:rw',
    suggestions: ['local:rw,remote:rw', 'local:rw', 'local:r,remote:r', 'local:w,remote:w', 'remote:rw', 'remote:r'],
    description: 'Cache behavior as comma-separated source:mode pairs (r = read, w = write) for the local and remote caches.',
  },
  { name: 'remote-only', type: 'boolean', section: 'caching', description: 'Ignore the local filesystem cache; only read and write the remote cache. Equivalent to --cache=remote:rw.' },
  { name: 'remote-cache-read-only', type: 'boolean', section: 'caching', description: 'Treat the remote cache as read only. Equivalent to --cache=remote:r;local:rw.' },
  { name: 'cache-dir', type: 'string', section: 'caching', placeholder: '.turbo/cache', watch: true, description: 'Override the filesystem cache directory.' },
  { name: 'cache-workers', type: 'number', section: 'caching', defaultValue: '10', description: 'Number of concurrent cache operations.' },
  { name: 'remote-cache-timeout', type: 'number', section: 'caching', global: true, placeholder: 'seconds', description: 'Timeout for all remote cache HTTP requests.' },

  // Output
  {
    name: 'log-order',
    type: 'enum',
    section: 'output',
    choices: ['auto', 'stream', 'grouped'],
    defaultValue: 'auto',
    watch: true,
    description: 'Task output order: "stream" as soon as available, "grouped" when each task finishes, "auto" lets turbo decide.',
  },
  {
    name: 'log-prefix',
    type: 'enum',
    section: 'output',
    choices: ['auto', 'task', 'none'],
    defaultValue: 'auto',
    watch: true,
    description: 'Prefix task logs with the task id ("task"), not at all ("none"), or let turbo decide ("auto").',
  },
  { name: 'json', type: 'boolean', section: 'output', watch: true, skipInDryRun: true, description: 'Output machine-readable NDJSON instead of human-readable text (disables the TUI).' },
  { name: 'log-file', type: 'optional', section: 'output', placeholder: '.turbo/logs/<epoch>.json', watch: true, skipInDryRun: true, description: 'Write structured JSON logs to a file (default path when no value is given).' },
  {
    name: 'graph',
    type: 'optional',
    section: 'output',
    placeholder: 'graph.html',
    suggestions: ['graph.html', 'graph.svg', 'graph.mermaid', 'graph.dot'],
    skipInDryRun: true,
    description: 'Generate a graph of the task execution instead of running (.svg, .html, .mermaid, .dot). Without a filename, a dot graph is printed.',
  },
  { name: 'color', type: 'boolean', section: 'output', global: true, watch: true, skipInDryRun: true, description: 'Force color usage in the terminal.' },
  { name: 'no-color', type: 'boolean', section: 'output', global: true, watch: true, skipInDryRun: true, description: 'Suppress color usage in the terminal.' },
  { name: 'verbosity', type: 'number', section: 'output', global: true, watch: true, placeholder: '1-3', description: 'Verbosity level, useful when debugging Turborepo or creating logs for issue reports.' },
  { name: 'profile', type: 'optional', section: 'output', placeholder: 'profile.json', skipInDryRun: true, description: "File to write turbo's performance profile to (load it in chrome://tracing)." },
  { name: 'anon-profile', type: 'optional', section: 'output', placeholder: 'profile.json', skipInDryRun: true, description: 'Like --profile, with all identifying data omitted.' },

  // Advanced
  { name: 'global-deps', type: 'string', section: 'advanced', placeholder: '.env*', watch: true, description: 'Glob of global filesystem dependencies to be hashed (e.g. .env files).' },
  {
    name: 'framework-inference',
    type: 'enum',
    section: 'advanced',
    choices: ['true', 'false'],
    defaultValue: 'true',
    watch: true,
    description: 'Whether to infer framework-specific environment variables for tasks.',
  },
  { name: 'single-package', type: 'boolean', section: 'advanced', watch: true, description: 'Run turbo in single-package mode.' },
  { name: 'root-turbo-json', type: 'string', section: 'advanced', global: true, placeholder: 'path/to/turbo.json', description: 'Use the turbo.json at this path instead of the one at the repository root.' },
  { name: 'skip-infer', type: 'boolean', section: 'advanced', global: true, watch: true, description: 'Skip attempts to infer which version of turbo the project is configured to use.' },
  { name: 'no-update-notifier', type: 'boolean', section: 'advanced', global: true, watch: true, description: 'Disable the turbo update notification.' },
  { name: 'dangerously-disable-package-manager-check', type: 'boolean', section: 'advanced', global: true, watch: true, description: 'Allow a missing "packageManager" field in package.json (turbo guesses the package manager).' },
  { name: 'api', type: 'string', section: 'advanced', global: true, placeholder: 'https://vercel.com/api', description: 'Override the endpoint for remote cache API calls.' },
  { name: 'login', type: 'string', section: 'advanced', global: true, placeholder: 'https://vercel.com', description: 'Override the login endpoint.' },
  { name: 'team', type: 'string', section: 'advanced', global: true, placeholder: 'team-slug', description: 'Team slug for remote cache API calls.' },
  { name: 'preflight', type: 'boolean', section: 'advanced', global: true, description: 'Precede remote cache HTTP requests with an OPTIONS request for authorization.' },
  { name: 'heap', type: 'string', section: 'advanced', global: true, placeholder: 'heap.pprof', skipInDryRun: true, description: 'File to save a pprof heap profile to.' },
  { name: 'trace', type: 'string', section: 'advanced', global: true, placeholder: 'trace.pprof', skipInDryRun: true, description: 'File to save a pprof trace to.' },
  { name: 'experimental-otel-enabled', type: 'boolean', section: 'advanced', global: true, skipInDryRun: true, description: 'Enable OpenTelemetry metrics export (experimental).' },
  { name: 'experimental-otel-protocol', type: 'enum', section: 'advanced', global: true, choices: ['grpc', 'http-protobuf'], skipInDryRun: true, description: 'OTLP transport protocol (experimental).' },
  { name: 'experimental-otel-endpoint', type: 'string', section: 'advanced', global: true, placeholder: 'http://localhost:4317', skipInDryRun: true, description: 'OTLP collector endpoint URL (experimental).' },
  { name: 'parallel', type: 'boolean', section: 'advanced', deprecated: true, description: 'Execute all tasks in parallel, ignoring dependencies. Use task configuration (persistent, with) instead.' },
  { name: 'daemon', type: 'boolean', section: 'advanced', deprecated: true, skipInDryRun: true, description: 'The daemon is no longer used for turbo run; will be removed in 3.0.' },
  { name: 'no-daemon', type: 'boolean', section: 'advanced', deprecated: true, skipInDryRun: true, description: 'The daemon is no longer used for turbo run; will be removed in 3.0.' },
];

const FLAG_BY_NAME = new Map(RUN_FLAGS.map((f) => [f.name, f]));

export function flagSpec(name: string): FlagSpec | undefined {
  return FLAG_BY_NAME.get(name);
}

/** True when the value means "flag not set". */
export function isUnset(v: FlagValue | undefined | null): boolean {
  return v === undefined || v === null || v === false || v === '';
}

/** Convert one flag to its CLI form, or undefined when unset. */
export function flagToArg(spec: FlagSpec, value: FlagValue | undefined): string | undefined {
  if (spec.type === 'optional') {
    if (value === true) return `--${spec.name}`;
    if (typeof value === 'string' && value.trim()) return `--${spec.name}=${value.trim()}`;
    return undefined;
  }
  if (isUnset(value)) return undefined;
  if (spec.type === 'boolean') return value ? `--${spec.name}` : undefined;
  const str = String(value).trim();
  if (!str) return undefined;
  return `--${spec.name}=${str}`;
}

/** Flags → args in catalog order. Unknown flag names are ignored. */
export function flagsToArgs(flags: Record<string, FlagValue | undefined>, opts: { dryRun?: boolean; watch?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const spec of RUN_FLAGS) {
    if (opts.dryRun && spec.skipInDryRun) continue;
    if (opts.watch && !spec.watch) continue;
    const arg = flagToArg(spec, flags[spec.name]);
    if (arg) out.push(arg);
  }
  return out;
}

/** Remove unset flags (for persistence / "modified" checks). */
export function compactFlags(flags: Record<string, FlagValue | undefined>): Record<string, FlagValue> {
  const out: Record<string, FlagValue> = {};
  for (const [k, v] of Object.entries(flags)) {
    const spec = FLAG_BY_NAME.get(k);
    if (!spec) continue;
    if (spec.type === 'optional' ? v === true || (typeof v === 'string' && v.trim() !== '') : !isUnset(v)) out[k] = v as FlagValue;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------------------------

export type RunScope = 'all' | 'filter' | 'affected';

export interface FilterSpec {
  /** Selected package names. */
  packages: string[];
  /** `pkg...`: include the package's dependencies. */
  includeDependencies: boolean;
  /** `...pkg`: include the package's dependents. */
  includeDependents: boolean;
  /** `^`: exclude the selected packages themselves (only with dependencies/dependents). */
  excludeSelf: boolean;
  /** Directory globs, e.g. "./apps/*" or "packages/**". */
  directories: string[];
  /** Git range, e.g. "main...HEAD" or "[HEAD^1]". */
  gitRange: string;
  /** Packages to exclude (`!pkg`). */
  excludePackages: string[];
  /** Raw filter expressions, used verbatim. */
  customFilters: string[];
}

export function emptyFilter(): FilterSpec {
  return {
    packages: [],
    includeDependencies: false,
    includeDependents: false,
    excludeSelf: false,
    directories: [],
    gitRange: '',
    excludePackages: [],
    customFilters: [],
  };
}

/** Filter expression for one package with dependency modifiers. May return 2 entries for `...^pkg^...`. */
export function packageSelector(name: string, mods: Pick<FilterSpec, 'includeDependencies' | 'includeDependents' | 'excludeSelf'>): string[] {
  const deps = mods.includeDependencies;
  const dependents = mods.includeDependents;
  const ex = mods.excludeSelf && (deps || dependents);
  if (!ex) return [`${dependents ? '...' : ''}${name}${deps ? '...' : ''}`];
  const out: string[] = [];
  if (dependents) out.push(`...^${name}`);
  if (deps) out.push(`${name}^...`);
  return out;
}

export function directorySelector(dir: string): string {
  const d = dir.trim().replace(/\\/g, '/');
  if (!d) return '';
  if (d.startsWith('./') || d.startsWith('../') || d.startsWith('{') || d === '.') return d;
  return `./${d.replace(/^\/+/, '')}`;
}

export function gitRangeSelector(range: string): string {
  const r = range.trim();
  if (!r) return '';
  return r.startsWith('[') || r.startsWith('...[') || r.includes('[') ? r : `[${r}]`;
}

/** Filter spec → filter expressions (without `--filter=`), deduped, in a stable order. */
export function filterExpressions(spec: FilterSpec): string[] {
  const out: string[] = [];
  for (const p of spec.packages) out.push(...packageSelector(p, spec));
  for (const d of spec.directories) out.push(directorySelector(d));
  out.push(gitRangeSelector(spec.gitRange));
  for (const p of spec.excludePackages) if (p.trim()) out.push(`!${p.trim().replace(/^!/, '')}`);
  for (const c of spec.customFilters) out.push(c.trim());
  return [...new Set(out.filter(Boolean))];
}

export function filterArgs(spec: FilterSpec): string[] {
  return filterExpressions(spec).map((f) => `--filter=${f}`);
}

// ---------------------------------------------------------------------------------------------
// Run options (Run Options webview model)
// ---------------------------------------------------------------------------------------------

export interface RunOptions {
  /** Task names or task ids ("build", "web#build", "//#lint"). */
  tasks: string[];
  scope: RunScope;
  filter: FilterSpec;
  /** Base ref for `--affected` (TURBO_SCM_BASE); empty = setting / turbo default. */
  affectedBase: string;
  flags: Record<string, FlagValue>;
  /** Raw text passed after `--`. */
  passThrough: string;
  /** `turbo watch` instead of `turbo run`. */
  watch?: boolean;
}

export function defaultRunOptions(partial: Partial<RunOptions> = {}): RunOptions {
  return {
    tasks: [],
    scope: 'all',
    affectedBase: '',
    flags: {},
    passThrough: '',
    ...partial,
    filter: { ...emptyFilter(), ...(partial.filter ?? {}) },
  };
}

/** Split a command-line string into args, honoring single/double quotes and backslash escapes in double quotes. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  let has = false;
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === '\\' && quote === '"' && (text[i + 1] === '"' || text[i + 1] === '\\')) cur += text[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) out.push(cur);
      cur = '';
      has = false;
    } else {
      cur += c;
    }
  }
  if (has || cur) out.push(cur);
  return out;
}

/** `turbo run|watch` args for the given options (excluding settings-provided defaults such as --ui). */
export function buildRunArgs(opts: RunOptions, mode: { dryRun?: boolean } = {}): string[] {
  const tasks = opts.tasks.map((t) => t.trim()).filter(Boolean);
  const args = [opts.watch && !mode.dryRun ? 'watch' : 'run', ...tasks];
  if (opts.scope === 'filter') args.push(...filterArgs(opts.filter));
  else if (opts.scope === 'affected') args.push('--affected');
  args.push(...flagsToArgs(opts.flags, { dryRun: mode.dryRun, watch: opts.watch && !mode.dryRun }));
  if (mode.dryRun) args.push('--dry=json');
  const pass = splitArgs(opts.passThrough ?? '');
  if (pass.length && !mode.dryRun) args.push('--', ...pass);
  return args;
}

/** Env needed for the options (TURBO_SCM_BASE for affected runs). */
export function runEnv(opts: Pick<RunOptions, 'scope' | 'affectedBase'>, defaultBase = ''): Record<string, string> | undefined {
  if (opts.scope !== 'affected') return undefined;
  const base = (opts.affectedBase || defaultBase).trim();
  return base ? { TURBO_SCM_BASE: base } : undefined;
}

/** Short human label for a run (terminal tab / recent tasks). */
export function runLabel(opts: RunOptions): string {
  const tasks = opts.tasks.filter(Boolean).join(' ') || '(no task)';
  const verb = opts.watch ? 'watch ' : '';
  if (opts.scope === 'affected') return `${verb}${tasks} (affected)`;
  if (opts.scope === 'filter') {
    const f = filterExpressions(opts.filter);
    if (f.length) return `${verb}${tasks} --filter=${f.join(',')}`;
  }
  return `${verb}${tasks}`;
}

/** Storage key for "remember last-used options per task". */
export function optionsKey(tasks: string[]): string {
  return [...new Set(tasks.map((t) => t.trim()).filter(Boolean))].sort().join(' ');
}

// ---------------------------------------------------------------------------------------------
// Quick runs from the Packages view / CodeLens
// ---------------------------------------------------------------------------------------------

export interface PackageLike {
  name: string;
  isRoot: boolean;
  absPath: string;
}

export interface TaskLike {
  taskName: string;
  inTurboJson: boolean;
  definitionKey?: string;
  command?: string;
}

export type TaskInvocation =
  | { kind: 'turbo'; args: string[] }
  | { kind: 'script'; command: string; args: string[]; cwd: string };

/** `<pm> run <script>` */
export function scriptCommand(pm: PackageManagerName, script: string): { command: string; args: string[] } {
  return { command: pm, args: ['run', script] };
}

/**
 * How to run one package task:
 *  - defined in turbo.json → `turbo run <task> --filter=<pkg>` (root: `turbo run //#task`)
 *  - otherwise turbo would fail ("Could not find task") or do nothing (root), so the
 *    package.json script is run directly with the package manager in the package directory.
 */
export function packageTaskInvocation(
  pkg: PackageLike,
  task: TaskLike,
  pm: PackageManagerName,
  mode: { dependents?: boolean; dependencies?: boolean } = {},
): TaskInvocation {
  if (task.inTurboJson) {
    if (pkg.isRoot || pkg.name === ROOT) return { kind: 'turbo', args: ['run', `${ROOT}#${task.taskName}`] };
    const selector = `${mode.dependents ? '...' : ''}${pkg.name}${mode.dependencies ? '...' : ''}`;
    return { kind: 'turbo', args: ['run', task.taskName, `--filter=${selector}`] };
  }
  const s = scriptCommand(pm, task.taskName);
  return { kind: 'script', command: s.command, args: s.args, cwd: pkg.absPath };
}

/** Command a user would type to run turbo (for display / clipboard). */
export function turboDisplayPrefix(pm: PackageManagerName, localInstall: boolean): string[] {
  if (!localInstall) return ['turbo'];
  switch (pm) {
    case 'pnpm':
      return ['pnpm', 'exec', 'turbo'];
    case 'yarn':
      return ['yarn', 'turbo'];
    case 'bun':
      return ['bunx', 'turbo'];
    default:
      return ['npx', 'turbo'];
  }
}

/** Quote an argument for display (POSIX-ish; good enough for both shells for typical args). */
export function displayQuote(arg: string): string {
  if (arg === '') return '""';
  if (/^[\w@%+=:,./#^\-*~[\]{}]+$/.test(arg) && !arg.startsWith('!')) return arg;
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`;
}

export function displayCommand(parts: string[]): string {
  return parts.map(displayQuote).join(' ');
}

/** Args for a `turbo` task definition from tasks.json (`{type:'turbo', task, filter, args}`). */
export function taskDefinitionArgs(def: { task?: string; filter?: string | string[]; args?: string[] }): string[] {
  const tasks = splitArgs(def.task ?? '');
  const filters = def.filter === undefined ? [] : Array.isArray(def.filter) ? def.filter : [def.filter];
  return ['run', ...tasks, ...filters.filter(Boolean).map((f) => `--filter=${f}`), ...(def.args ?? [])];
}

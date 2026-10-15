// Pure helpers for Turborepo run summaries (`turbo run --summarize` -> .turbo/runs/<id>.json).
// No vscode import: unit tested with vitest.
import path from 'node:path';

export interface RawEnvVars {
  specified?: { env?: string[] | null; passThroughEnv?: string[] | null };
  configured?: string[] | null;
  inferred?: string[] | null;
  passthrough?: string[] | null;
}

export interface RawTaskSummary {
  taskId: string;
  task: string;
  package: string;
  hash: string;
  inputs?: Record<string, string>;
  hashOfExternalDependencies?: string;
  cache?: { local?: boolean; remote?: boolean; status?: string; source?: string; timeSaved?: number; sha?: string };
  command?: string;
  cliArguments?: string[];
  outputs?: string[] | null;
  excludedOutputs?: string[] | null;
  logFile?: string;
  directory?: string;
  dependencies?: string[];
  dependents?: string[];
  with?: string[];
  resolvedTaskDefinition?: Record<string, unknown>;
  expandedOutputs?: string[];
  framework?: string;
  envMode?: string;
  environmentVariables?: RawEnvVars;
  execution?: { startTime?: number; endTime?: number; exitCode?: number; error?: string };
}

export interface RawRunSummary {
  id: string;
  version?: string;
  turboVersion?: string;
  monorepo?: boolean;
  globalCacheInputs?: {
    files?: Record<string, string>;
    hashOfExternalDependencies?: string;
    environmentVariables?: RawEnvVars;
    [k: string]: unknown;
  };
  execution?: {
    command?: string;
    repoPath?: string;
    success?: number;
    failed?: number;
    cached?: number;
    attempted?: number;
    startTime?: number;
    endTime?: number;
    exitCode?: number;
  };
  packages?: string[];
  envMode?: string;
  frameworkInference?: boolean;
  user?: string;
  scm?: { type?: string; sha?: string; branch?: string };
  tasks?: RawTaskSummary[];
}

export type TaskStatus = 'HIT' | 'MISS' | 'FAILED' | 'SKIPPED';

export interface TaskView {
  taskId: string;
  task: string;
  package: string;
  hash: string;
  status: TaskStatus;
  /** "LOCAL" | "REMOTE" for cache hits. */
  cacheSource?: string;
  timeSaved: number;
  startTime?: number;
  endTime?: number;
  durationMs?: number;
  exitCode?: number;
  error?: string;
  command?: string;
  /** Absolute package directory. */
  directory: string;
  /** Absolute log file path. */
  logFile?: string;
  inputs: Record<string, string>;
  outputs: string[];
  expandedOutputs: string[];
  env: { configured: string[]; inferred: string[]; passthrough: string[]; specified: string[] };
  dependencies: string[];
  dependents: string[];
  definition: Record<string, unknown>;
  framework?: string;
  hashOfExternalDependencies?: string;
}

export interface RunStats {
  total: number;
  cached: number;
  /** 0..1 */
  hitRate: number;
  failed: number;
  executed: number;
  /** Sum of `timeSaved` of cache hits (ms). */
  timeSaved: number;
  /** Sum of task durations (ms). */
  cpuTime: number;
}

export interface RunSummaryView {
  id: string;
  /** Absolute path of the summary file. */
  path: string;
  /** Absolute monorepo root the run belongs to. */
  root: string;
  command: string;
  /** Command without "turbo run", e.g. "build lint --filter=web". */
  shortCommand: string;
  /** Task names that were requested, e.g. ["build","lint"]. */
  taskNames: string[];
  startTime?: number;
  endTime?: number;
  durationMs?: number;
  exitCode?: number;
  success: boolean;
  turboVersion?: string;
  scm?: { type?: string; sha?: string; branch?: string };
  envMode?: string;
  packages: string[];
  user?: string;
  stats: RunStats;
  tasks: TaskView[];
}

export function parseRunSummary(text: string): RawRunSummary {
  const json = JSON.parse(text) as RawRunSummary;
  if (!json || typeof json !== 'object' || !Array.isArray(json.tasks)) throw new Error('Not a turbo run summary (missing "tasks")');
  return json;
}

/** Monorepo root for a summary at `<root>/.turbo/runs/<id>.json`. */
export function rootFromSummaryPath(summaryPath: string): string {
  return path.resolve(path.dirname(summaryPath), '..', '..');
}

export function taskStatus(t: RawTaskSummary): TaskStatus {
  const exit = t.execution?.exitCode;
  if (t.execution?.error || (typeof exit === 'number' && exit !== 0)) return 'FAILED';
  if (t.cache?.status === 'HIT') return 'HIT';
  if (!t.execution) return 'SKIPPED';
  return 'MISS';
}

/** "turbo run build lint --filter=web" -> { short: "build lint --filter=web", tasks: ["build","lint"] } */
export function splitCommand(command: string | undefined): { short: string; tasks: string[] } {
  const cmd = (command ?? '').trim();
  const short = cmd.replace(/^(?:\S*[\\/])?turbo(?:\.exe|\.cmd)?\s+(?:run\s+)?/, '');
  const tasks: string[] = [];
  const tokens = short.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '--') break;
    if (tok.startsWith('-')) continue;
    // Skip values of flags given as "--flag value"
    const prev = tokens[i - 1];
    if (prev && /^--?[\w-]+$/.test(prev) && !['--continue', '--summarize', '--dry', '--dry-run', '--parallel', '--affected', '--force', '--only'].includes(prev)) continue;
    tasks.push(tok);
  }
  return { short, tasks };
}

function arr(v: string[] | null | undefined): string[] {
  return Array.isArray(v) ? v : [];
}

export function computeStats(tasks: TaskView[]): RunStats {
  const total = tasks.length;
  const cached = tasks.filter((t) => t.status === 'HIT').length;
  const failed = tasks.filter((t) => t.status === 'FAILED').length;
  const executed = tasks.filter((t) => t.status === 'MISS' || t.status === 'FAILED').length;
  const timeSaved = tasks.filter((t) => t.status === 'HIT').reduce((s, t) => s + (t.timeSaved || 0), 0);
  const cpuTime = tasks.reduce((s, t) => s + (t.durationMs ?? 0), 0);
  return { total, cached, hitRate: total ? cached / total : 0, failed, executed, timeSaved, cpuTime };
}

/** Normalized, render-ready view of a run summary. */
export function toView(raw: RawRunSummary, summaryPath: string): RunSummaryView {
  const root = rootFromSummaryPath(summaryPath);
  const repoRoot = raw.execution?.repoPath ? path.resolve(root, raw.execution.repoPath) : root;
  const abs = (p: string | undefined) => (p ? path.resolve(repoRoot, p.replace(/[\\/]/g, path.sep)) : undefined);
  const tasks: TaskView[] = (raw.tasks ?? []).map((t) => {
    const start = t.execution?.startTime;
    const end = t.execution?.endTime;
    const ev = t.environmentVariables ?? {};
    return {
      taskId: t.taskId,
      task: t.task,
      package: t.package,
      hash: t.hash,
      status: taskStatus(t),
      cacheSource: t.cache?.source,
      timeSaved: t.cache?.timeSaved ?? 0,
      startTime: start,
      endTime: end,
      durationMs: typeof start === 'number' && typeof end === 'number' ? Math.max(0, end - start) : undefined,
      exitCode: t.execution?.exitCode,
      error: t.execution?.error,
      command: t.command,
      directory: abs(t.directory) ?? repoRoot,
      logFile: abs(t.logFile),
      inputs: t.inputs ?? {},
      outputs: arr(t.outputs),
      expandedOutputs: arr(t.expandedOutputs),
      env: {
        configured: arr(ev.configured),
        inferred: arr(ev.inferred),
        passthrough: arr(ev.passthrough),
        specified: [...arr(ev.specified?.env), ...arr(ev.specified?.passThroughEnv)],
      },
      dependencies: arr(t.dependencies),
      dependents: arr(t.dependents),
      definition: t.resolvedTaskDefinition ?? {},
      framework: t.framework || undefined,
      hashOfExternalDependencies: t.hashOfExternalDependencies,
    };
  });
  const ex = raw.execution ?? {};
  const { short, tasks: taskNames } = splitCommand(ex.command);
  const stats = computeStats(tasks);
  const exitCode = ex.exitCode;
  return {
    id: raw.id,
    path: summaryPath,
    root,
    command: ex.command ?? 'turbo run',
    shortCommand: short,
    taskNames: taskNames.length ? taskNames : [...new Set(tasks.map((t) => t.task))],
    startTime: ex.startTime,
    endTime: ex.endTime,
    durationMs: typeof ex.startTime === 'number' && typeof ex.endTime === 'number' ? Math.max(0, ex.endTime - ex.startTime) : undefined,
    exitCode,
    success: (exitCode ?? 0) === 0 && stats.failed === 0,
    turboVersion: raw.turboVersion,
    scm: raw.scm,
    envMode: raw.envMode,
    packages: raw.packages ?? [],
    user: raw.user || undefined,
    stats,
    tasks,
  };
}

// ---------------------------------------------------------------------------
// Formatting

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !isFinite(ms)) return '–';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(2) : s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rs = Math.round(s % 60);
  if (m < 60) return `${m}m ${rs}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function timeAgo(ts: number | undefined, now = Date.now()): string {
  if (!ts) return '';
  const d = Math.max(0, now - ts) / 1000;
  if (d < 45) return 'just now';
  if (d < 90) return '1 min ago';
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 5400) return '1 hour ago';
  if (d < 86400) return `${Math.round(d / 3600)} hours ago`;
  if (d < 172800) return 'yesterday';
  return `${Math.round(d / 86400)} days ago`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Short one-line description used in the tree: "7 tasks · 7 cached · 44ms". */
export function describeRun(v: RunSummaryView): string {
  const parts = [`${v.stats.total} task${v.stats.total === 1 ? '' : 's'}`, `${v.stats.cached} cached`];
  if (v.stats.failed) parts.push(`${v.stats.failed} failed`);
  parts.push(formatDuration(v.durationMs));
  return parts.join(' · ');
}

/** Turbo's log file name for a task: `turbo-<task>.log` with ":" encoded as "$colon$". */
export function taskLogFileName(task: string): string {
  return `turbo-${task.replace(/:/g, '$colon$')}.log`;
}

// ---------------------------------------------------------------------------
// Comparison between two runs

export interface InputChange {
  file: string;
  change: 'added' | 'removed' | 'modified';
}

export interface TaskDiff {
  taskId: string;
  kind: 'added' | 'removed' | 'changed' | 'unchanged';
  hashBefore?: string;
  hashAfter?: string;
  statusBefore?: TaskStatus;
  statusAfter?: TaskStatus;
  durationBefore?: number;
  durationAfter?: number;
  inputs: InputChange[];
  envChanges: InputChange[];
  externalDepsChanged: boolean;
  commandChanged: boolean;
  definitionChanged: boolean;
}

export interface RunDiff {
  baseId: string;
  targetId: string;
  tasks: TaskDiff[];
  globalInputs: InputChange[];
  globalExternalDepsChanged: boolean;
  counts: { added: number; removed: number; changed: number; unchanged: number };
}

function diffRecord(before: Record<string, string>, after: Record<string, string>): InputChange[] {
  const out: InputChange[] = [];
  for (const [k, v] of Object.entries(after)) {
    if (!(k in before)) out.push({ file: k, change: 'added' });
    else if (before[k] !== v) out.push({ file: k, change: 'modified' });
  }
  for (const k of Object.keys(before)) if (!(k in after)) out.push({ file: k, change: 'removed' });
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Env entries are "NAME=hash"; turn them into a record. */
function envRecord(t: TaskView): Record<string, string> {
  const rec: Record<string, string> = {};
  for (const e of [...t.env.configured, ...t.env.inferred, ...t.env.passthrough]) {
    const i = e.indexOf('=');
    rec[i < 0 ? e : e.slice(0, i)] = i < 0 ? '' : e.slice(i + 1);
  }
  return rec;
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as any)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Diff `target` against `base` (the older run). */
export function diffRuns(base: RawRunSummary, target: RawRunSummary, basePath = 'base.json', targetPath = 'target.json'): RunDiff {
  const a = toView(base, basePath);
  const b = toView(target, targetPath);
  const byId = new Map(a.tasks.map((t) => [t.taskId, t]));
  const seen = new Set<string>();
  const tasks: TaskDiff[] = [];
  for (const t of b.tasks) {
    const prev = byId.get(t.taskId);
    seen.add(t.taskId);
    if (!prev) {
      tasks.push({
        taskId: t.taskId,
        kind: 'added',
        hashAfter: t.hash,
        statusAfter: t.status,
        durationAfter: t.durationMs,
        inputs: [],
        envChanges: [],
        externalDepsChanged: false,
        commandChanged: false,
        definitionChanged: false,
      });
      continue;
    }
    const inputs = diffRecord(prev.inputs, t.inputs);
    const envChanges = diffRecord(envRecord(prev), envRecord(t));
    const externalDepsChanged = (prev.hashOfExternalDependencies ?? '') !== (t.hashOfExternalDependencies ?? '');
    const commandChanged = (prev.command ?? '') !== (t.command ?? '');
    const definitionChanged = stableStringify(prev.definition) !== stableStringify(t.definition);
    tasks.push({
      taskId: t.taskId,
      kind: prev.hash !== t.hash ? 'changed' : 'unchanged',
      hashBefore: prev.hash,
      hashAfter: t.hash,
      statusBefore: prev.status,
      statusAfter: t.status,
      durationBefore: prev.durationMs,
      durationAfter: t.durationMs,
      inputs,
      envChanges,
      externalDepsChanged,
      commandChanged,
      definitionChanged,
    });
  }
  for (const t of a.tasks) {
    if (seen.has(t.taskId)) continue;
    tasks.push({
      taskId: t.taskId,
      kind: 'removed',
      hashBefore: t.hash,
      statusBefore: t.status,
      durationBefore: t.durationMs,
      inputs: [],
      envChanges: [],
      externalDepsChanged: false,
      commandChanged: false,
      definitionChanged: false,
    });
  }
  const order = { changed: 0, added: 1, removed: 2, unchanged: 3 } as const;
  tasks.sort((x, y) => order[x.kind] - order[y.kind] || x.taskId.localeCompare(y.taskId));
  const counts = { added: 0, removed: 0, changed: 0, unchanged: 0 };
  tasks.forEach((t) => counts[t.kind]++);
  return {
    baseId: base.id,
    targetId: target.id,
    tasks,
    globalInputs: diffRecord(base.globalCacheInputs?.files ?? {}, target.globalCacheInputs?.files ?? {}),
    globalExternalDepsChanged: (base.globalCacheInputs?.hashOfExternalDependencies ?? '') !== (target.globalCacheInputs?.hashOfExternalDependencies ?? ''),
    counts,
  };
}

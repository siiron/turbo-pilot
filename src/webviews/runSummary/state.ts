// Pure state, sorting, filtering, and formatting helpers for the Run Summary webview.
// Free of vscode and DOM imports so unit tests can import it directly.
import type { RunOption } from '../../features/cache/runSummaryProtocol';
import type { RunDiff, RunSummaryView, TaskDiff, TaskStatus, TaskView } from '../../features/cache/summary';

export type SortKey = 'start' | 'taskId' | 'status' | 'duration' | 'exitCode' | 'hash';

export interface UiState {
  sort: SortKey;
  dir: 1 | -1;
  filter: string;
  statusFilter: TaskStatus | 'ALL';
  expanded: string[];
  compare?: string;
}

export interface RunSummaryState {
  ui: UiState;
  view?: RunSummaryView;
  others: RunOption[];
  diff?: { diff: RunDiff; base: RunOption };
  diffError?: string;
  diffLoading: boolean;
}

export type TimedTask = TaskView & { startTime: number; endTime: number };

export interface DiffReason {
  text: string;
  muted?: boolean;
}

export const STATUS_LABEL: Record<TaskStatus, string> = {
  HIT: 'Cache hit',
  MISS: 'Executed',
  FAILED: 'Failed',
  SKIPPED: 'Not run',
};

export const STATUS_ICON: Record<TaskStatus, string> = {
  HIT: 'database',
  MISS: 'play-circle',
  FAILED: 'error',
  SKIPPED: 'circle-slash',
};

export const STATUS_CLASS: Record<TaskStatus, string> = {
  HIT: 'hit',
  MISS: 'miss',
  FAILED: 'failed',
  SKIPPED: 'skipped',
};

const STATUS_ORDER: Record<TaskStatus, number> = { FAILED: 0, MISS: 1, HIT: 2, SKIPPED: 3 };

export function createRunSummaryState(saved?: UiState): RunSummaryState {
  return {
    ui: saved ?? { sort: 'start', dir: 1, filter: '', statusFilter: 'ALL', expanded: [] },
    others: [],
    diffLoading: false,
  };
}

export function pkgFile(t: TaskView, rel: string): string {
  const sep = t.directory.includes('\\') ? '\\' : '/';
  return `${t.directory}${sep}${rel.replace(/\//g, sep)}`;
}

export function niceStep(total: number, target = 6): number {
  const raw = total / target;
  const pow = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (raw <= m * pow) return m * pow;
  }
  return 10 * pow;
}

export function getTimedTasks(tasks: TaskView[]): TimedTask[] {
  return tasks
    .filter((t): t is TimedTask => t.startTime !== undefined && t.endTime !== undefined)
    .sort((a, b) => a.startTime - b.startTime || a.taskId.localeCompare(b.taskId));
}

const SORT_COMPARATORS: Record<SortKey, (a: TaskView, b: TaskView) => number> = {
  start: (a, b) => (a.startTime ?? 0) - (b.startTime ?? 0),
  taskId: (a, b) => a.taskId.localeCompare(b.taskId),
  status: (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
  duration: (a, b) => (a.durationMs ?? -1) - (b.durationMs ?? -1),
  exitCode: (a, b) => (a.exitCode ?? -1) - (b.exitCode ?? -1),
  hash: (a, b) => a.hash.localeCompare(b.hash),
};

export function sortTasks(tasks: TaskView[], sort: SortKey, dir: 1 | -1): TaskView[] {
  const compare = SORT_COMPARATORS[sort];
  return [...tasks].sort((a, b) => compare(a, b) * dir || a.taskId.localeCompare(b.taskId));
}

export function filterTasks(tasks: TaskView[], statusFilter: TaskStatus | 'ALL', filter: string): TaskView[] {
  const q = filter.trim().toLowerCase();
  return tasks.filter(
    (t) => (statusFilter === 'ALL' || t.status === statusFilter) && (!q || t.taskId.toLowerCase().includes(q) || t.hash.includes(q)),
  );
}

export function describeTaskDiffReasons(t: TaskDiff): DiffReason[] {
  const reasons: DiffReason[] = [];
  if (t.kind === 'added') reasons.push({ text: 'task only in newer run', muted: true });
  if (t.kind === 'removed') reasons.push({ text: 'task only in older run', muted: true });
  if (t.inputs.length) reasons.push({ text: `${t.inputs.length} input file${t.inputs.length === 1 ? '' : 's'}` });
  if (t.envChanges.length) reasons.push({ text: `${t.envChanges.length} env var${t.envChanges.length === 1 ? '' : 's'}` });
  if (t.externalDepsChanged) reasons.push({ text: 'external dependencies' });
  if (t.commandChanged) reasons.push({ text: 'command' });
  if (t.definitionChanged) reasons.push({ text: 'task definition' });
  if (t.kind === 'changed' && !reasons.length) reasons.push({ text: 'upstream dependency hash / global hash', muted: true });
  return reasons;
}

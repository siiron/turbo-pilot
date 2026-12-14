// Pure state, badge, cache-status, and dependency filter helpers for the Package Details webview.
// Free of vscode and DOM imports so unit tests can import it directly.
import type { DependencyRow, DetailsTask, PackageDetailsModel } from '../../features/details/model';
import type { GraphTask } from '../../features/graph/model';

export interface ViewState {
  closed: string[];
  depFilter: string;
}

export type CacheState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; tasks: Record<string, GraphTask>; turboVersion?: string; at: number }
  | { status: 'error'; message: string };

export interface DetailsState {
  view: ViewState;
  model: PackageDetailsModel | null | undefined;
  missing?: string;
  cache: CacheState;
}

export interface BadgeSpec {
  text: string;
  kind?: string;
  title?: string;
}

const DEP_TYPES = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

export function createDetailsState(saved?: Partial<ViewState>): DetailsState {
  return {
    view: { closed: [], depFilter: '', ...(saved ?? {}) },
    model: undefined,
    cache: { status: 'idle' },
  };
}

export function isRoot(m: PackageDetailsModel): boolean {
  return m.isRoot || m.name === '//';
}

export function taskRef(m: PackageDetailsModel, task: string): string {
  return `${m.name}#${task}`;
}

export function formatCacheStatus(info: GraphTask): string {
  if (info.cacheDisabled) return 'caching disabled';
  if (info.cacheStatus !== 'HIT') return 'MISS';
  const parts = [info.cacheLocal ? ' (local)' : '', info.cacheRemote ? ' (remote)' : ''].join('');
  return `HIT${parts}`;
}

function cachePolicyBadge(t: DetailsTask): BadgeSpec {
  if (!t.inTurboJson) return { text: 'not in turbo.json', kind: 'warning', title: 'Plain package.json script: turbo does not orchestrate or cache it' };
  if (!t.cache) return { text: 'cache: false', title: 'Turbo never caches this task' };
  return { text: 'cacheable', kind: 'success', title: 'Turbo caches the outputs of this task' };
}

function dryRunCacheBadge(info: GraphTask): BadgeSpec | undefined {
  if (info.cacheDisabled) return undefined;
  if (info.cacheStatus === 'HIT') {
    const where = `${info.cacheLocal ? ' locally' : ''}${info.cacheRemote ? ' remotely' : ''}`;
    return { text: 'HIT', kind: 'success', title: `Cached${where}` };
  }
  return { text: 'MISS', kind: 'warning', title: 'Not cached: running would execute the task' };
}

export function getTaskBadges(t: DetailsTask, info?: GraphTask): BadgeSpec[] {
  const badges: BadgeSpec[] = [cachePolicyBadge(t)];
  if (t.persistent) badges.push({ text: 'persistent', title: 'Long-running task (dev server / watcher)' });
  if (t.interactive) badges.push({ text: 'interactive', title: 'Accepts stdin' });
  if (t.inTurboJson && !t.command) badges.push({ text: 'no script', title: 'turbo.json defines the task but this package has no such script' });
  const cacheBadge = info ? dryRunCacheBadge(info) : undefined;
  if (cacheBadge) badges.push(cacheBadge);
  return badges;
}

export function filterExternalDeps(deps: DependencyRow[], query: string): DependencyRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return deps;
  return deps.filter((d) => d.name.toLowerCase().includes(q) || d.type.toLowerCase().includes(q));
}

export function countExternalDepTypes(deps: DependencyRow[]): Array<[string, number]> {
  return DEP_TYPES.map((type): [string, number] => [type, deps.filter((d) => d.type === type).length]).filter(([, n]) => n > 0);
}

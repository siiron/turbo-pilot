// Pure presentation helpers for the Cache & Run Summaries tree view.
// Free of vscode imports so Vitest can cover them directly.
import path from 'node:path';
import type { DaemonStatus } from './daemon';
import type { CacheDir, DirStats } from './localCache';
import { describeTokenSource, type RemoteCacheStatus } from './remoteCache';
import { describeRun, formatBytes, formatDuration, type RunSummaryView, type TaskStatus, type TaskView, taskLogFileName, timeAgo } from './summary';

export type CacheIconKind = 'hit' | 'failed' | 'skipped' | 'miss' | 'ok' | 'error' | 'fullTurbo';

export interface TaskLogTarget {
  logFile: string;
  label: string;
}

export interface PackageRef {
  name: string;
  absPath: string;
}

export function taskIconKind(status: TaskStatus): CacheIconKind {
  switch (status) {
    case 'HIT':
      return 'hit';
    case 'FAILED':
      return 'failed';
    case 'SKIPPED':
      return 'skipped';
    default:
      return 'miss';
  }
}

export function taskDescription(t: TaskView): string {
  const parts: string[] = [];
  if (t.status === 'HIT') parts.push(`cache hit${t.cacheSource ? ` (${t.cacheSource.toLowerCase()})` : ''}`);
  else if (t.status === 'FAILED') parts.push(`failed${t.exitCode !== undefined ? ` · exit ${t.exitCode}` : ''}`);
  else if (t.status === 'SKIPPED') parts.push('not run');
  else parts.push('cache miss');
  if (t.durationMs !== undefined) parts.push(formatDuration(t.durationMs));
  if (t.status === 'HIT' && t.timeSaved) parts.push(`saved ${formatDuration(t.timeSaved)}`);
  return parts.join(' · ');
}

export function remoteSectionDescription(r: RemoteCacheStatus): string {
  if (!r.enabled) return 'disabled in turbo.json';
  if (r.loggedIn && r.linked) return r.selfHosted ? 'connected (self-hosted)' : `connected · ${r.teamSlug ?? r.teamId}`;
  if (r.loggedIn) return 'logged in · not linked';
  if (r.linked) return 'linked · not logged in';
  return 'not connected';
}

export function localSectionDescription(
  local: Array<CacheDir & { stats?: DirStats }>,
  loading: boolean,
): string | undefined {
  const main = local.find((d) => d.kind !== 'legacy');
  const total = local.reduce((s, d) => s + (d.stats?.bytes ?? 0), 0);
  const entries = local.reduce((s, d) => s + (d.stats?.entries ?? 0), 0);
  if (loading && !main?.stats) return 'calculating…';
  if (!main?.stats) return undefined;
  return local.some((d) => d.stats?.exists) ? `${formatBytes(total)} · ${entries} entr${entries === 1 ? 'y' : 'ies'}` : 'empty';
}

export function daemonSectionDescription(daemon: DaemonStatus | undefined, loading: boolean): string | undefined {
  if (loading) return 'checking…';
  if (!daemon) return undefined;
  if (daemon.running) return 'running';
  if (daemon.unknown) return 'unknown';
  return 'not running';
}

export function teamSourceLabel(source: RemoteCacheStatus['teamSource']): string {
  if (source === 'env') return 'TURBO_TEAM / TURBO_TEAMID';
  if (source === 'repoConfig') return '.turbo/config.json';
  if (source === 'turboJson') return 'turbo.json remoteCache';
  return '';
}

export function remoteAuthTooltip(r: RemoteCacheStatus): string {
  if (!r.loggedIn) {
    return 'No auth token found in `TURBO_TOKEN`, the turbo global config or a Vercel CLI login.\n\nClick to run `turbo login`.';
  }
  let tip = `An auth token was found (**${describeTokenSource(r)}**${r.tokenFile ? ` — \`${r.tokenFile}\`` : ''}).\n\nThe token itself is never read into the UI.`;
  if (r.tokenSource === 'env') tip += '\n\n_Note: environment variables are those of the VS Code process._';
  return tip;
}

export function remoteLinkTooltip(r: RemoteCacheStatus): string {
  const source = teamSourceLabel(r.teamSource);
  if (!r.linked) return 'This repository is not linked to a remote cache team.\n\nClick to run `turbo link`.';
  return `Team: **${r.teamSlug ?? '–'}**${r.teamId ? `\n\nTeam ID: \`${r.teamId}\`` : ''}\n\nSource: ${source}`;
}

export function localCacheTooltip(d: CacheDir & { stats?: DirStats }): string {
  const kindLabel = d.kind === 'legacy' ? 'Legacy cache (turbo 1.x)' : d.kind === 'configured' ? 'Configured cache directory' : 'Local cache';
  const s = d.stats;
  let tip = `**${kindLabel}**\n\n\`${d.path}\``;
  if (s?.exists) {
    tip += `\n\n${s.entries} cached task artifact(s), ${s.files} file(s), ${formatBytes(s.bytes)}`;
    if (s.newest) tip += `\n\nLast write: ${new Date(s.newest).toLocaleString()}`;
  }
  return tip;
}

export function localCacheDescription(stats?: DirStats): string {
  if (!stats?.exists) return 'not created yet';
  return `${formatBytes(stats.bytes)} · ${stats.entries} entr${stats.entries === 1 ? 'y' : 'ies'}`;
}

export function daemonStatusLabel(d: DaemonStatus): string {
  if (d.running) return 'Running';
  if (d.unknown) return 'Status unknown';
  return 'Not running';
}

export function daemonStatusDescription(d: DaemonStatus): string | undefined {
  if (!d.running) return undefined;
  return d.uptimeMs !== undefined ? `up ${formatDuration(d.uptimeMs)}` : d.message;
}

export function daemonStatusTooltip(d: DaemonStatus): string {
  return d.message ?? (d.running ? 'The turbo daemon is running.' : 'The turbo daemon is not running. It starts automatically when needed (e.g. by `turbo watch`).');
}

export function runSummaryTitle(v: RunSummaryView, mtimeMs: number): string {
  const when = timeAgo(v.startTime ?? mtimeMs);
  const name = v.taskNames.length ? v.taskNames.join(', ') : v.shortCommand || 'run';
  return `${name} · ${when}`;
}

export function runSummaryIconKind(v: RunSummaryView): CacheIconKind {
  if (!v.success) return 'error';
  if (v.stats.total > 0 && v.stats.cached === v.stats.total) return 'fullTurbo';
  return 'ok';
}

export function runSummaryTooltipMarkdown(v: RunSummaryView): string {
  const lines = [`**\`${v.command}\`**\n\n`];
  if (v.startTime) lines.push(`$(calendar) ${new Date(v.startTime).toLocaleString()}  \n`);
  lines.push(`$(clock) ${formatDuration(v.durationMs)} · exit ${v.exitCode ?? '–'}  \n`);
  lines.push(`$(checklist) ${v.stats.total} tasks · ${v.stats.cached} cached (${Math.round(v.stats.hitRate * 100)}%) · ${v.stats.failed} failed  \n`);
  if (v.stats.timeSaved) lines.push(`$(zap) ${formatDuration(v.stats.timeSaved)} saved by cache  \n`);
  if (v.scm?.branch || v.scm?.sha) lines.push(`$(git-branch) ${v.scm.branch ?? ''} ${v.scm.sha ? v.scm.sha.slice(0, 8) : ''}  \n`);
  if (v.turboVersion) lines.push(`turbo ${v.turboVersion}`);
  return lines.join('');
}

export function taskSummaryTooltipMarkdown(t: TaskView): string {
  const lines = [`**${t.taskId}** — ${t.status}${t.cacheSource ? ` (${t.cacheSource})` : ''}\n\n`];
  if (t.command) lines.push(`\`${t.command}\`\n\n`);
  lines.push(`Duration: ${formatDuration(t.durationMs)}${t.exitCode !== undefined ? ` · exit ${t.exitCode}` : ''}  \n`);
  lines.push(`Hash: \`${t.hash}\`  \n`);
  if (t.error) lines.push(`\n$(error) ${t.error.replace(/[\\`*_[\]]/g, (c) => `\\${c}`)}\n`);
  lines.push(`\n_Click to open the task log (the log reflects the latest run of this task)._`);
  return lines.join('');
}

/** Resolve a run-summary file path from a command argument. */
export function resolveSummaryPath(arg: unknown): string | undefined {
  if (typeof arg === 'string') return arg;
  if (!arg || typeof arg !== 'object') return undefined;
  const a = arg as Record<string, unknown>;
  if (typeof a.fsPath === 'string') return a.fsPath;
  if (a.kind === 'run' || a.kind === 'task') {
    const summary = a.summary as { path?: string } | undefined;
    return summary?.path;
  }
  if (typeof a.path === 'string') return a.path;
  return undefined;
}

function resolveTaskIdLog(arg: string, packages: PackageRef[]): TaskLogTarget | undefined {
  const idx = arg.lastIndexOf('#');
  const pkg = packages.find((p) => p.name === arg.slice(0, idx));
  if (!pkg) return undefined;
  return { logFile: path.join(pkg.absPath, '.turbo', taskLogFileName(arg.slice(idx + 1))), label: arg };
}

function resolveTaskNodeLog(task: { taskId?: string; logFile?: string; directory?: string; task?: string }): TaskLogTarget | undefined {
  if (!task.taskId) return undefined;
  const logFile = task.logFile ?? (task.directory ? path.join(task.directory, '.turbo', taskLogFileName(task.task ?? '')) : undefined);
  return logFile ? { logFile, label: task.taskId } : undefined;
}

function resolveLooseLogObject(a: Record<string, unknown>): TaskLogTarget | undefined {
  if (typeof a.logFile !== 'string' && typeof a.directory !== 'string') return undefined;
  const logFile = typeof a.logFile === 'string' ? a.logFile : path.join(String(a.directory), '.turbo', taskLogFileName(String(a.task ?? '')));
  const label = typeof a.taskId === 'string' ? a.taskId : path.basename(logFile);
  return { logFile, label };
}

/** Resolve a task log file path from a command argument. */
export function resolveTaskLogTarget(arg: unknown, packages: PackageRef[] = []): TaskLogTarget | undefined {
  if (typeof arg === 'string') return arg.includes('#') ? resolveTaskIdLog(arg, packages) : { logFile: arg, label: path.basename(arg) };
  if (!arg || typeof arg !== 'object') return undefined;
  const a = arg as Record<string, unknown>;
  if (typeof a.fsPath === 'string') return { logFile: a.fsPath, label: path.basename(a.fsPath) };
  if (a.kind === 'task' && a.task && typeof a.task === 'object') {
    return resolveTaskNodeLog(a.task as { taskId?: string; logFile?: string; directory?: string; task?: string });
  }
  return resolveLooseLogObject(a);
}

export { describeRun };

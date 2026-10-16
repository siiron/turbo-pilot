import * as vscode from 'vscode';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { TurboWorkspace } from '../../core/types';
import { cacheDirs, CacheDir, dirStats, DirStats } from './localCache';
import { describeTokenSource, detectRemoteCache, RemoteCacheStatus } from './remoteCache';
import { DaemonStatus, parseDaemonStatus } from './daemon';
import { describeRun, formatBytes, formatDuration, TaskView, timeAgo } from './summary';
import { LoadedSummary, SummaryStore } from './summaryStore';

export type SectionId = 'remote' | 'local' | 'daemon' | 'runs';

export interface SectionNode {
  kind: 'section';
  id: SectionId;
}
export interface InfoNode {
  kind: 'info';
  id: string;
  label: string;
  description?: string;
  tooltip?: string | vscode.MarkdownString;
  icon?: vscode.ThemeIcon;
  command?: vscode.Command;
  contextValue?: string;
}
export interface RunNode {
  kind: 'run';
  summary: LoadedSummary;
}
export interface TaskSummaryNode {
  kind: 'task';
  summary: LoadedSummary;
  task: TaskView;
}
export type CacheNode = SectionNode | InfoNode | RunNode | TaskSummaryNode;

const SUMMARY_LIMIT = 30;

const color = (id: string) => new vscode.ThemeColor(id);
const ico = (name: string, c?: string) => new vscode.ThemeIcon(name, c ? color(c) : undefined);

function cmd(command: string, title: string, ...args: unknown[]): vscode.Command {
  return { command, title, arguments: args };
}

function relPath(root: string, p: string): string {
  const rel = path.relative(root, p);
  return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? p : rel.replace(/\\/g, '/');
}

export function taskIcon(t: TaskView): vscode.ThemeIcon {
  switch (t.status) {
    case 'HIT':
      return ico('database', 'charts.green');
    case 'FAILED':
      return ico('error', 'testing.iconFailed');
    case 'SKIPPED':
      return ico('circle-slash', 'disabledForeground');
    default:
      return ico('play-circle', 'charts.blue');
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

export class CacheTreeProvider implements vscode.TreeDataProvider<CacheNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<CacheNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;

  private ws: TurboWorkspace | undefined;
  private remote: RemoteCacheStatus | undefined;
  private local: Array<CacheDir & { stats?: DirStats }> = [];
  private localLoading: Promise<void> | undefined;
  private localAbort: AbortController | undefined;
  private daemon: DaemonStatus | undefined;
  private daemonLoading = false;
  private summaries: { summaries: LoadedSummary[]; total: number; errors: string[] } | undefined;
  private readonly sections = new Map<SectionId, SectionNode>();

  constructor(
    private readonly tc: TurboPilot,
    readonly store: SummaryStore,
  ) {
    for (const id of ['remote', 'local', 'daemon', 'runs'] as SectionId[]) this.sections.set(id, { kind: 'section', id });
  }

  dispose() {
    this.localAbort?.abort();
    this.emitter.dispose();
  }

  /** Re-read everything (daemon status only if it was already loaded). */
  refresh(opts: { daemon?: boolean } = {}) {
    this.remote = undefined;
    this.summaries = undefined;
    this.resetLocal();
    if (opts.daemon !== false && this.daemon) this.daemon = undefined;
    this.emitter.fire();
  }

  refreshSection(id: SectionId) {
    if (id === 'runs') this.summaries = undefined;
    if (id === 'remote') this.remote = undefined;
    if (id === 'local') this.resetLocal();
    if (id === 'daemon') this.daemon = undefined;
    this.emitter.fire(this.sections.get(id));
  }

  get loadedSummaries(): LoadedSummary[] {
    return this.summaries?.summaries ?? [];
  }

  async getChildren(node?: CacheNode): Promise<CacheNode[]> {
    if (!node) {
      this.ws = await this.tc.workspace.get();
      if (!this.ws) {
        return [
          {
            kind: 'info',
            id: 'noWorkspace',
            label: 'No Turborepo workspace found',
            description: 'click to refresh',
            tooltip: 'Open a folder that contains a root turbo.json.',
            icon: ico('info'),
            command: cmd('turboPilot.refresh', 'Refresh'),
          },
        ];
      }
      this.ensureLocal(this.ws);
      return [...this.sections.values()];
    }
    const ws = this.ws;
    if (!ws) return [];
    if (node.kind === 'section') {
      switch (node.id) {
        case 'remote':
          return this.remoteChildren(ws);
        case 'local':
          return this.localChildren(ws);
        case 'daemon':
          return this.daemonChildren(ws);
        case 'runs':
          return this.runChildren(ws);
      }
    }
    if (node.kind === 'run') {
      return [...node.summary.view.tasks]
        .sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0) || a.taskId.localeCompare(b.taskId))
        .map((task) => ({ kind: 'task', summary: node.summary, task }) as TaskSummaryNode);
    }
    return [];
  }

  getParent(): undefined {
    return undefined;
  }

  getTreeItem(node: CacheNode): vscode.TreeItem {
    switch (node.kind) {
      case 'section':
        return this.sectionItem(node.id);
      case 'info': {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        item.id = node.id;
        item.description = node.description;
        item.tooltip = node.tooltip;
        item.iconPath = node.icon;
        item.command = node.command;
        item.contextValue = node.contextValue;
        return item;
      }
      case 'run':
        return this.runItem(node.summary);
      case 'task':
        return this.taskItem(node);
    }
  }

  // -------------------------------------------------------------------------
  // Sections

  private sectionItem(id: SectionId): vscode.TreeItem {
    const E = vscode.TreeItemCollapsibleState.Expanded;
    const C = vscode.TreeItemCollapsibleState.Collapsed;
    let item: vscode.TreeItem;
    switch (id) {
      case 'remote': {
        item = new vscode.TreeItem('Remote Cache', E);
        item.iconPath = ico('cloud');
        const r = this.ws ? this.getRemote(this.ws) : undefined;
        if (r) {
          if (!r.enabled) item.description = 'disabled in turbo.json';
          else if (r.loggedIn && r.linked) item.description = r.selfHosted ? 'connected (self-hosted)' : `connected · ${r.teamSlug ?? r.teamId}`;
          else if (r.loggedIn) item.description = 'logged in · not linked';
          else if (r.linked) item.description = 'linked · not logged in';
          else item.description = 'not connected';
        }
        break;
      }
      case 'local': {
        item = new vscode.TreeItem('Local Cache', C);
        item.iconPath = ico('database');
        const main = this.local.find((d) => d.kind !== 'legacy');
        const total = this.local.reduce((s, d) => s + (d.stats?.bytes ?? 0), 0);
        const entries = this.local.reduce((s, d) => s + (d.stats?.entries ?? 0), 0);
        if (this.localLoading && !main?.stats) item.description = 'calculating…';
        else if (main?.stats) item.description = this.local.some((d) => d.stats?.exists) ? `${formatBytes(total)} · ${entries} entr${entries === 1 ? 'y' : 'ies'}` : 'empty';
        break;
      }
      case 'daemon': {
        item = new vscode.TreeItem('Daemon', C);
        item.iconPath = ico('server-process');
        if (this.daemonLoading) item.description = 'checking…';
        else if (this.daemon) item.description = this.daemon.running ? 'running' : this.daemon.unknown ? 'unknown' : 'not running';
        break;
      }
      case 'runs': {
        item = new vscode.TreeItem('Run Summaries', E);
        item.iconPath = ico('history');
        if (this.summaries) item.description = this.summaries.total ? `${this.summaries.total}` : 'none';
        item.tooltip = 'Summaries written by `turbo run … --summarize` to .turbo/runs';
        break;
      }
    }
    item.id = `section:${id}`;
    item.contextValue = `cacheSection-${id}`;
    return item;
  }

  // -------------------------------------------------------------------------
  // Remote

  private getRemote(ws: TurboWorkspace): RemoteCacheStatus {
    if (!this.remote) this.remote = detectRemoteCache(ws.root, ws.turboJson as Record<string, unknown>);
    return this.remote;
  }

  private remoteChildren(ws: TurboWorkspace): CacheNode[] {
    const r = this.getRemote(ws);
    const out: InfoNode[] = [];
    const tokenTip = new vscode.MarkdownString(
      r.loggedIn
        ? `An auth token was found (**${describeTokenSource(r)}**${r.tokenFile ? ` — \`${r.tokenFile}\`` : ''}).\n\nThe token itself is never read into the UI.` +
            (r.tokenSource === 'env' ? '\n\n_Note: environment variables are those of the VS Code process._' : '')
        : 'No auth token found in `TURBO_TOKEN`, the turbo global config or a Vercel CLI login.\n\nClick to run `turbo login`.',
    );
    out.push({
      kind: 'info',
      id: 'remote:auth',
      label: r.loggedIn ? 'Logged in' : 'Not logged in',
      description: r.loggedIn ? describeTokenSource(r) : undefined,
      tooltip: tokenTip,
      icon: r.loggedIn ? ico('account', 'testing.iconPassed') : ico('account'),
      command: r.loggedIn ? undefined : cmd('turboPilot.login', 'Log in'),
    });
    const teamSourceText = r.teamSource === 'env' ? 'TURBO_TEAM / TURBO_TEAMID' : r.teamSource === 'repoConfig' ? '.turbo/config.json' : r.teamSource === 'turboJson' ? 'turbo.json remoteCache' : '';
    out.push({
      kind: 'info',
      id: 'remote:link',
      label: r.linked ? `Linked to ${r.teamSlug ?? r.teamId}` : 'Repository not linked',
      description: r.linked ? teamSourceText : undefined,
      tooltip: new vscode.MarkdownString(
        r.linked
          ? `Team: **${r.teamSlug ?? '–'}**${r.teamId ? `\n\nTeam ID: \`${r.teamId}\`` : ''}\n\nSource: ${teamSourceText}`
          : 'This repository is not linked to a remote cache team.\n\nClick to run `turbo link`.',
      ),
      icon: r.linked ? ico('link', 'testing.iconPassed') : ico('link'),
      command: r.linked ? (r.repoConfigPath ? cmd('vscode.open', 'Open config', vscode.Uri.file(r.repoConfigPath)) : undefined) : cmd('turboPilot.link', 'Link'),
    });
    if (r.selfHosted || r.apiUrlSource !== 'default') {
      out.push({
        kind: 'info',
        id: 'remote:api',
        label: r.selfHosted ? 'Self-hosted API' : 'API',
        description: r.apiUrl,
        tooltip: `Remote cache API: ${r.apiUrl}\nSource: ${r.apiUrlSource}${r.loginUrl ? `\nLogin URL: ${r.loginUrl}` : ''}`,
        icon: ico('globe'),
      });
    }
    if (!r.enabled) {
      out.push({
        kind: 'info',
        id: 'remote:disabled',
        label: 'Remote caching disabled',
        description: 'remoteCache.enabled = false',
        icon: ico('warning', 'editorWarning.foreground'),
        command: cmd('vscode.open', 'Open turbo.json', vscode.Uri.file(ws.turboJsonPath)),
      });
    }
    if (r.signature) {
      out.push({ kind: 'info', id: 'remote:signature', label: 'Signed artifacts', description: 'remoteCache.signature = true', icon: ico('workspace-trusted') });
    }
    if (r.envFlags.length) {
      out.push({
        kind: 'info',
        id: 'remote:env',
        label: 'Environment overrides',
        description: r.envFlags.join(', '),
        tooltip: r.envFlags.join('\n'),
        icon: ico('symbol-variable'),
      });
    }
    if (r.loggedIn) out.push({ kind: 'info', id: 'remote:logout', label: 'Log out', icon: ico('sign-out'), command: cmd('turboPilot.logout', 'Log out') });
    else out.push({ kind: 'info', id: 'remote:login', label: 'Log in…', icon: ico('sign-in'), command: cmd('turboPilot.login', 'Log in') });
    if (r.linked && r.teamSource === 'repoConfig')
      out.push({ kind: 'info', id: 'remote:unlink', label: 'Unlink repository', icon: ico('debug-disconnect'), command: cmd('turboPilot.unlink', 'Unlink') });
    else if (!r.linked) out.push({ kind: 'info', id: 'remote:linkAction', label: 'Link repository…', icon: ico('plug'), command: cmd('turboPilot.link', 'Link') });
    out.push({
      kind: 'info',
      id: 'remote:docs',
      label: 'Learn about Remote Caching',
      icon: ico('book'),
      command: cmd('vscode.open', 'Open docs', vscode.Uri.parse('https://turborepo.com/docs/core-concepts/remote-caching')),
    });
    return out;
  }

  // -------------------------------------------------------------------------
  // Local cache

  /** Drop local stats and cancel a walk still in progress. */
  private resetLocal() {
    this.localAbort?.abort();
    this.localAbort = undefined;
    this.local = [];
    this.localLoading = undefined;
  }

  private ensureLocal(ws: TurboWorkspace) {
    if (this.localLoading) return;
    this.local = cacheDirs(ws.root, ws.turboJson as Record<string, unknown>).map((d) => ({ ...d }));
    const dirs = this.local;
    const abort = (this.localAbort = new AbortController());
    this.localLoading = (async () => {
      await Promise.all(dirs.map(async (d) => (d.stats = await dirStats(d.path, abort.signal))));
      if (abort.signal.aborted) return;
      if (this.local === dirs) {
        this.emitter.fire(this.sections.get('local'));
      }
    })().catch((e) => this.tc.log.error(e));
  }

  private async localChildren(ws: TurboWorkspace): Promise<CacheNode[]> {
    this.ensureLocal(ws);
    await this.localLoading;
    const out: InfoNode[] = [];
    for (const d of this.local) {
      if (d.kind === 'legacy' && !d.stats?.exists) continue;
      const s = d.stats;
      const label = relPath(ws.root, d.path);
      out.push({
        kind: 'info',
        id: `local:${d.path}`,
        label,
        description: !s?.exists ? 'not created yet' : `${formatBytes(s.bytes)} · ${s.entries} entr${s.entries === 1 ? 'y' : 'ies'}`,
        tooltip: new vscode.MarkdownString(
          `**${d.kind === 'legacy' ? 'Legacy cache (turbo 1.x)' : d.kind === 'configured' ? 'Configured cache directory' : 'Local cache'}**\n\n\`${d.path}\`` +
            (s?.exists ? `\n\n${s.entries} cached task artifact(s), ${s.files} file(s), ${formatBytes(s.bytes)}${s.newest ? `\n\nLast write: ${new Date(s.newest).toLocaleString()}` : ''}` : ''),
        ),
        icon: ico(d.kind === 'legacy' ? 'archive' : 'folder'),
        command: s?.exists ? cmd('revealFileInOS', 'Reveal', vscode.Uri.file(d.path)) : undefined,
      });
    }
    if (this.local.some((d) => d.stats?.exists && d.stats.files > 0)) {
      out.push({ kind: 'info', id: 'local:clear', label: 'Clear local cache…', icon: ico('trash'), command: cmd('turboPilot.clearLocalCache', 'Clear') });
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Daemon

  private loadDaemon(ws: TurboWorkspace) {
    if (this.daemonLoading) return;
    this.daemonLoading = true;
    this.emitter.fire(this.sections.get('daemon'));
    void this.tc.cli
      .exec(ws.root, ws.packageManager, ['daemon', 'status', '--json'], { timeoutMs: 30_000 })
      .then((res) => (this.daemon = parseDaemonStatus(res.stdout, res.stderr)))
      .catch((e) => (this.daemon = { running: false, unknown: true, message: String(e) }))
      .finally(() => {
        this.daemonLoading = false;
        this.emitter.fire(this.sections.get('daemon'));
      });
  }

  private daemonChildren(ws: TurboWorkspace): CacheNode[] {
    if (!this.daemon) {
      this.loadDaemon(ws);
      return [{ kind: 'info', id: 'daemon:loading', label: 'Checking daemon status…', icon: ico('loading~spin') }];
    }
    const d = this.daemon;
    const out: InfoNode[] = [];
    out.push({
      kind: 'info',
      id: 'daemon:status',
      label: d.running ? 'Running' : d.unknown ? 'Status unknown' : 'Not running',
      description: d.running ? (d.uptimeMs !== undefined ? `up ${formatDuration(d.uptimeMs)}` : d.message) : undefined,
      tooltip: d.message ?? (d.running ? 'The turbo daemon is running.' : 'The turbo daemon is not running. It starts automatically when needed (e.g. by `turbo watch`).'),
      icon: d.running ? ico('pass', 'testing.iconPassed') : d.unknown ? ico('question') : ico('circle-outline'),
      command: cmd('turboPilot.daemonStatus', 'Status'),
    });
    if (d.logFile) {
      out.push({ kind: 'info', id: 'daemon:log', label: 'Daemon log', description: path.basename(d.logFile), tooltip: d.logFile, icon: ico('output'), command: cmd('vscode.open', 'Open log', vscode.Uri.file(d.logFile)) });
    }
    out.push({ kind: 'info', id: 'daemon:restart', label: d.running ? 'Restart daemon' : 'Start daemon', icon: ico('debug-restart'), command: cmd('turboPilot.daemonRestart', 'Restart') });
    if (d.running) out.push({ kind: 'info', id: 'daemon:stop', label: 'Stop daemon', icon: ico('debug-stop'), command: cmd('turboPilot.daemonStop', 'Stop') });
    out.push({ kind: 'info', id: 'daemon:clean', label: 'Clean daemon state', icon: ico('clear-all'), command: cmd('turboPilot.daemonClean', 'Clean') });
    return out;
  }

  // -------------------------------------------------------------------------
  // Run summaries

  private async runChildren(ws: TurboWorkspace): Promise<CacheNode[]> {
    if (!this.summaries) {
      this.summaries = await this.store.list(ws.root, SUMMARY_LIMIT);
      for (const e of this.summaries.errors) this.tc.log.warn(`Run summary skipped: ${e}`);
      // Update the section description (count)
      setTimeout(() => this.emitter.fire(this.sections.get('runs')), 0);
    }
    const { summaries, total } = this.summaries;
    if (!summaries.length) {
      return [
        {
          kind: 'info',
          id: 'runs:empty',
          label: 'No run summaries yet',
          description: 'run with --summarize',
          tooltip: new vscode.MarkdownString(
            'Turborepo writes a run summary to `.turbo/runs/<id>.json` when you pass `--summarize` (or set `TURBO_RUN_SUMMARY=true`).\n\nUse **Run with --summarize** below or add `--summarize` to `turboPilot.extraRunArgs`.',
          ),
          icon: ico('info'),
        },
        {
          kind: 'info',
          id: 'runs:summarize',
          label: 'Run a task with --summarize…',
          icon: ico('play'),
          command: cmd('turboPilot.cache.runWithSummarize', 'Run with --summarize'),
        },
        {
          kind: 'info',
          id: 'runs:docs',
          label: 'Learn about run summaries',
          icon: ico('book'),
          command: cmd('vscode.open', 'Docs', vscode.Uri.parse('https://turborepo.com/docs/reference/run#--summarize')),
        },
      ];
    }
    const out: CacheNode[] = summaries.map((s) => ({ kind: 'run', summary: s }) as RunNode);
    if (total > summaries.length) {
      out.push({
        kind: 'info',
        id: 'runs:more',
        label: `${total - summaries.length} older summaries`,
        description: 'reveal folder',
        icon: ico('ellipsis'),
        command: cmd('revealFileInOS', 'Reveal', vscode.Uri.file(path.join(ws.root, '.turbo', 'runs'))),
      });
    }
    return out;
  }

  private runItem(s: LoadedSummary): vscode.TreeItem {
    const v = s.view;
    const when = timeAgo(v.startTime ?? s.mtimeMs);
    const name = v.taskNames.length ? v.taskNames.join(', ') : v.shortCommand || 'run';
    const item = new vscode.TreeItem(`${name} · ${when}`, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `run:${s.path}`;
    item.description = describeRun(v);
    const fullTurbo = v.success && v.stats.total > 0 && v.stats.cached === v.stats.total;
    item.iconPath = !v.success ? ico('error', 'testing.iconFailed') : fullTurbo ? ico('zap', 'charts.yellow') : ico('pass', 'testing.iconPassed');
    item.contextValue = 'runSummary';
    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`**\`${v.command}\`**\n\n`);
    if (v.startTime) md.appendMarkdown(`$(calendar) ${new Date(v.startTime).toLocaleString()}  \n`);
    md.appendMarkdown(`$(clock) ${formatDuration(v.durationMs)} · exit ${v.exitCode ?? '–'}  \n`);
    md.appendMarkdown(
      `$(checklist) ${v.stats.total} tasks · ${v.stats.cached} cached (${Math.round(v.stats.hitRate * 100)}%) · ${v.stats.failed} failed  \n`,
    );
    if (v.stats.timeSaved) md.appendMarkdown(`$(zap) ${formatDuration(v.stats.timeSaved)} saved by cache  \n`);
    if (v.scm?.branch || v.scm?.sha) md.appendMarkdown(`$(git-branch) ${v.scm.branch ?? ''} ${v.scm.sha ? v.scm.sha.slice(0, 8) : ''}  \n`);
    if (v.turboVersion) md.appendMarkdown(`turbo ${v.turboVersion}`);
    item.tooltip = md;
    item.command = cmd('turboPilot.showRunSummary', 'Show Run Summary', s.path);
    return item;
  }

  private taskItem(node: TaskSummaryNode): vscode.TreeItem {
    const t = node.task;
    const item = new vscode.TreeItem(t.taskId, vscode.TreeItemCollapsibleState.None);
    item.id = `task:${node.summary.path}:${t.taskId}`;
    item.description = taskDescription(t);
    item.iconPath = taskIcon(t);
    item.contextValue = 'taskSummary';
    const md = new vscode.MarkdownString(undefined, true);
    md.appendMarkdown(`**${t.taskId}** — ${t.status}${t.cacheSource ? ` (${t.cacheSource})` : ''}\n\n`);
    if (t.command) md.appendMarkdown(`\`${t.command}\`\n\n`);
    md.appendMarkdown(`Duration: ${formatDuration(t.durationMs)}${t.exitCode !== undefined ? ` · exit ${t.exitCode}` : ''}  \n`);
    md.appendMarkdown(`Hash: \`${t.hash}\`  \n`);
    if (t.error) md.appendMarkdown(`\n$(error) ${t.error.replace(/[\\`*_[\]]/g, (c) => '\\' + c)}\n`);
    md.appendMarkdown(`\n_Click to open the task log (the log reflects the latest run of this task)._`);
    item.tooltip = md;
    item.command = cmd('turboPilot.openTaskLog', 'Open Task Log', node);
    return item;
  }
}

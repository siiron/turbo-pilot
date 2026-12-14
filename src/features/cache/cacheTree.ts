import path from 'node:path';
import * as vscode from 'vscode';
import type { TurboPilot } from '../../core/context';
import type { TurboWorkspace } from '../../core/types';
import {
  daemonSectionDescription,
  daemonStatusDescription,
  daemonStatusLabel,
  daemonStatusTooltip,
  describeRun,
  localCacheDescription,
  localCacheTooltip,
  localSectionDescription,
  remoteAuthTooltip,
  remoteLinkTooltip,
  remoteSectionDescription,
  runSummaryIconKind,
  runSummaryTitle,
  runSummaryTooltipMarkdown,
  taskDescription,
  taskIconKind,
  taskSummaryTooltipMarkdown,
  teamSourceLabel,
} from './cacheViewPresentation';
import { type DaemonStatus, parseDaemonStatus } from './daemon';
import { type CacheDir, cacheDirs, type DirStats, dirStats } from './localCache';
import { describeTokenSource, detectRemoteCache, type RemoteCacheStatus } from './remoteCache';
import type { TaskView } from './summary';
import type { LoadedSummary, SummaryStore } from './summaryStore';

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

function taskIcon(t: TaskView): vscode.ThemeIcon {
  switch (taskIconKind(t.status)) {
    case 'hit':
      return ico('database', 'charts.green');
    case 'failed':
      return ico('error', 'testing.iconFailed');
    case 'skipped':
      return ico('circle-slash', 'disabledForeground');
    default:
      return ico('play-circle', 'charts.blue');
  }
}

function runIcon(kind: ReturnType<typeof runSummaryIconKind>): vscode.ThemeIcon {
  if (kind === 'error') return ico('error', 'testing.iconFailed');
  if (kind === 'fullTurbo') return ico('zap', 'charts.yellow');
  return ico('pass', 'testing.iconPassed');
}

function md(text: string): vscode.MarkdownString {
  const out = new vscode.MarkdownString(text, true);
  out.supportThemeIcons = true;
  return out;
}

function info(partial: Omit<InfoNode, 'kind'>): InfoNode {
  return { kind: 'info', ...partial };
}

export class CacheTreeProvider implements vscode.TreeDataProvider<CacheNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<CacheNode | undefined>();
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
    this.emitter.fire(undefined);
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
          info({
            id: 'noWorkspace',
            label: 'No Turborepo workspace found',
            description: 'click to refresh',
            tooltip: 'Open a folder that contains a root turbo.json.',
            icon: ico('info'),
            command: cmd('turboPilot.refresh', 'Refresh'),
          }),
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

  private sectionItem(id: SectionId): vscode.TreeItem {
    const E = vscode.TreeItemCollapsibleState.Expanded;
    const C = vscode.TreeItemCollapsibleState.Collapsed;
    const item =
      id === 'remote'
        ? this.remoteSectionItem(E)
        : id === 'local'
          ? this.localSectionItem(C)
          : id === 'daemon'
            ? this.daemonSectionItem(C)
            : this.runsSectionItem(E);
    item.id = `section:${id}`;
    item.contextValue = `cacheSection-${id}`;
    return item;
  }

  private remoteSectionItem(state: vscode.TreeItemCollapsibleState): vscode.TreeItem {
    const item = new vscode.TreeItem('Remote Cache', state);
    item.iconPath = ico('cloud');
    const r = this.ws ? this.getRemote(this.ws) : undefined;
    if (r) item.description = remoteSectionDescription(r);
    return item;
  }

  private localSectionItem(state: vscode.TreeItemCollapsibleState): vscode.TreeItem {
    const item = new vscode.TreeItem('Local Cache', state);
    item.iconPath = ico('database');
    item.description = localSectionDescription(this.local, !!this.localLoading);
    return item;
  }

  private daemonSectionItem(state: vscode.TreeItemCollapsibleState): vscode.TreeItem {
    const item = new vscode.TreeItem('Daemon', state);
    item.iconPath = ico('server-process');
    item.description = daemonSectionDescription(this.daemon, this.daemonLoading);
    return item;
  }

  private runsSectionItem(state: vscode.TreeItemCollapsibleState): vscode.TreeItem {
    const item = new vscode.TreeItem('Run Summaries', state);
    item.iconPath = ico('history');
    if (this.summaries) item.description = this.summaries.total ? `${this.summaries.total}` : 'none';
    item.tooltip = 'Summaries written by `turbo run … --summarize` to .turbo/runs';
    return item;
  }

  private getRemote(ws: TurboWorkspace): RemoteCacheStatus {
    if (!this.remote) this.remote = detectRemoteCache(ws.root, ws.turboJson as Record<string, unknown>);
    return this.remote;
  }

  private remoteChildren(ws: TurboWorkspace): CacheNode[] {
    const r = this.getRemote(ws);
    return [
      this.remoteAuthNode(r),
      this.remoteLinkNode(r),
      ...this.remoteOptionalNodes(r, ws),
      ...this.remoteActionNodes(r),
      info({
        id: 'remote:docs',
        label: 'Learn about Remote Caching',
        icon: ico('book'),
        command: cmd('vscode.open', 'Open docs', vscode.Uri.parse('https://turborepo.com/docs/core-concepts/remote-caching')),
      }),
    ];
  }

  private remoteAuthNode(r: RemoteCacheStatus): InfoNode {
    return info({
      id: 'remote:auth',
      label: r.loggedIn ? 'Logged in' : 'Not logged in',
      description: r.loggedIn ? describeTokenSource(r) : undefined,
      tooltip: md(remoteAuthTooltip(r)),
      icon: r.loggedIn ? ico('account', 'testing.iconPassed') : ico('account'),
      command: r.loggedIn ? undefined : cmd('turboPilot.login', 'Log in'),
    });
  }

  private remoteLinkNode(r: RemoteCacheStatus): InfoNode {
    const source = teamSourceLabel(r.teamSource);
    return info({
      id: 'remote:link',
      label: r.linked ? `Linked to ${r.teamSlug ?? r.teamId}` : 'Repository not linked',
      description: r.linked ? source : undefined,
      tooltip: md(remoteLinkTooltip(r)),
      icon: r.linked ? ico('link', 'testing.iconPassed') : ico('link'),
      command: r.linked ? (r.repoConfigPath ? cmd('vscode.open', 'Open config', vscode.Uri.file(r.repoConfigPath)) : undefined) : cmd('turboPilot.link', 'Link'),
    });
  }

  private remoteOptionalNodes(r: RemoteCacheStatus, ws: TurboWorkspace): InfoNode[] {
    const out: InfoNode[] = [];
    if (r.selfHosted || r.apiUrlSource !== 'default') {
      out.push(
        info({
          id: 'remote:api',
          label: r.selfHosted ? 'Self-hosted API' : 'API',
          description: r.apiUrl,
          tooltip: `Remote cache API: ${r.apiUrl}\nSource: ${r.apiUrlSource}${r.loginUrl ? `\nLogin URL: ${r.loginUrl}` : ''}`,
          icon: ico('globe'),
        }),
      );
    }
    if (!r.enabled) {
      out.push(
        info({
          id: 'remote:disabled',
          label: 'Remote caching disabled',
          description: 'remoteCache.enabled = false',
          icon: ico('warning', 'editorWarning.foreground'),
          command: cmd('vscode.open', 'Open turbo.json', vscode.Uri.file(ws.turboJsonPath)),
        }),
      );
    }
    if (r.signature) out.push(info({ id: 'remote:signature', label: 'Signed artifacts', description: 'remoteCache.signature = true', icon: ico('workspace-trusted') }));
    if (r.envFlags.length) {
      out.push(info({ id: 'remote:env', label: 'Environment overrides', description: r.envFlags.join(', '), tooltip: r.envFlags.join('\n'), icon: ico('symbol-variable') }));
    }
    return out;
  }

  private remoteActionNodes(r: RemoteCacheStatus): InfoNode[] {
    const out: InfoNode[] = [];
    if (r.loggedIn) out.push(info({ id: 'remote:logout', label: 'Log out', icon: ico('sign-out'), command: cmd('turboPilot.logout', 'Log out') }));
    else out.push(info({ id: 'remote:login', label: 'Log in…', icon: ico('sign-in'), command: cmd('turboPilot.login', 'Log in') }));
    if (r.linked && r.teamSource === 'repoConfig') out.push(info({ id: 'remote:unlink', label: 'Unlink repository', icon: ico('debug-disconnect'), command: cmd('turboPilot.unlink', 'Unlink') }));
    else if (!r.linked) out.push(info({ id: 'remote:linkAction', label: 'Link repository…', icon: ico('plug'), command: cmd('turboPilot.link', 'Link') }));
    return out;
  }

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
      if (this.local === dirs) this.emitter.fire(this.sections.get('local'));
    })().catch((e) => this.tc.log.error(e));
  }

  private async localChildren(ws: TurboWorkspace): Promise<CacheNode[]> {
    this.ensureLocal(ws);
    await this.localLoading;
    const out: InfoNode[] = [];
    for (const d of this.local) {
      if (d.kind === 'legacy' && !d.stats?.exists) continue;
      out.push(
        info({
          id: `local:${d.path}`,
          label: relPath(ws.root, d.path),
          description: localCacheDescription(d.stats),
          tooltip: md(localCacheTooltip(d)),
          icon: ico(d.kind === 'legacy' ? 'archive' : 'folder'),
          command: d.stats?.exists ? cmd('revealFileInOS', 'Reveal', vscode.Uri.file(d.path)) : undefined,
        }),
      );
    }
    if (this.local.some((d) => d.stats?.exists && d.stats.files > 0)) {
      out.push(info({ id: 'local:clear', label: 'Clear local cache…', icon: ico('trash'), command: cmd('turboPilot.clearLocalCache', 'Clear') }));
    }
    return out;
  }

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
      return [info({ id: 'daemon:loading', label: 'Checking daemon status…', icon: ico('loading~spin') })];
    }
    const d = this.daemon;
    const out: InfoNode[] = [
      info({
        id: 'daemon:status',
        label: daemonStatusLabel(d),
        description: daemonStatusDescription(d),
        tooltip: daemonStatusTooltip(d),
        icon: d.running ? ico('pass', 'testing.iconPassed') : d.unknown ? ico('question') : ico('circle-outline'),
        command: cmd('turboPilot.daemonStatus', 'Status'),
      }),
    ];
    if (d.logFile) {
      out.push(info({ id: 'daemon:log', label: 'Daemon log', description: path.basename(d.logFile), tooltip: d.logFile, icon: ico('output'), command: cmd('vscode.open', 'Open log', vscode.Uri.file(d.logFile)) }));
    }
    out.push(info({ id: 'daemon:restart', label: d.running ? 'Restart daemon' : 'Start daemon', icon: ico('debug-restart'), command: cmd('turboPilot.daemonRestart', 'Restart') }));
    if (d.running) out.push(info({ id: 'daemon:stop', label: 'Stop daemon', icon: ico('debug-stop'), command: cmd('turboPilot.daemonStop', 'Stop') }));
    out.push(info({ id: 'daemon:clean', label: 'Clean daemon state', icon: ico('clear-all'), command: cmd('turboPilot.daemonClean', 'Clean') }));
    return out;
  }

  private async runChildren(ws: TurboWorkspace): Promise<CacheNode[]> {
    if (!this.summaries) {
      this.summaries = await this.store.list(ws.root, SUMMARY_LIMIT);
      for (const e of this.summaries.errors) this.tc.log.warn(`Run summary skipped: ${e}`);
      setTimeout(() => this.emitter.fire(this.sections.get('runs')), 0);
    }
    const { summaries, total } = this.summaries;
    if (!summaries.length) return this.emptyRunNodes();
    const out: CacheNode[] = summaries.map((s) => ({ kind: 'run', summary: s }) as RunNode);
    if (total > summaries.length) {
      out.push(
        info({
          id: 'runs:more',
          label: `${total - summaries.length} older summaries`,
          description: 'reveal folder',
          icon: ico('ellipsis'),
          command: cmd('revealFileInOS', 'Reveal', vscode.Uri.file(path.join(ws.root, '.turbo', 'runs'))),
        }),
      );
    }
    return out;
  }

  private emptyRunNodes(): CacheNode[] {
    return [
      info({
        id: 'runs:empty',
        label: 'No run summaries yet',
        description: 'run with --summarize',
        tooltip: md(
          'Turborepo writes a run summary to `.turbo/runs/<id>.json` when you pass `--summarize` (or set `TURBO_RUN_SUMMARY=true`).\n\nUse **Run with --summarize** below or add `--summarize` to `turboPilot.extraRunArgs`.',
        ),
        icon: ico('info'),
      }),
      info({
        id: 'runs:summarize',
        label: 'Run a task with --summarize…',
        icon: ico('play'),
        command: cmd('turboPilot.cache.runWithSummarize', 'Run with --summarize'),
      }),
      info({
        id: 'runs:docs',
        label: 'Learn about run summaries',
        icon: ico('book'),
        command: cmd('vscode.open', 'Docs', vscode.Uri.parse('https://turborepo.com/docs/reference/run#--summarize')),
      }),
    ];
  }

  private runItem(s: LoadedSummary): vscode.TreeItem {
    const v = s.view;
    const item = new vscode.TreeItem(runSummaryTitle(v, s.mtimeMs), vscode.TreeItemCollapsibleState.Collapsed);
    item.id = `run:${s.path}`;
    item.description = describeRun(v);
    item.iconPath = runIcon(runSummaryIconKind(v));
    item.contextValue = 'runSummary';
    item.tooltip = md(runSummaryTooltipMarkdown(v));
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
    item.tooltip = md(taskSummaryTooltipMarkdown(t));
    item.command = cmd('turboPilot.openTaskLog', 'Open Task Log', node);
    return item;
  }
}

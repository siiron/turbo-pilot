// Run Summary webview: header, KPIs, Gantt timeline, sortable task table, details, run comparison.
import { executeCommand, h, icon, onMessage, openFile, post, ready, vscode } from '../shared/vscode';
import './style.css';
import type { RunDiff, RunSummaryView, TaskView, TaskStatus } from '../../features/cache/summary';
import type { RunOption, RunSummaryInMsg, RunSummaryOutMsg } from '../../features/cache/runSummaryPanel';

// ---------------------------------------------------------------------------
// State

type SortKey = 'start' | 'taskId' | 'status' | 'duration' | 'exitCode' | 'hash';
interface UiState {
  sort: SortKey;
  dir: 1 | -1;
  filter: string;
  statusFilter: TaskStatus | 'ALL';
  expanded: string[];
  compare?: string;
}

const saved = vscode.getState<UiState>();
const ui: UiState = saved ?? { sort: 'start', dir: 1, filter: '', statusFilter: 'ALL', expanded: [] };
let view: RunSummaryView | undefined;
let others: RunOption[] = [];
let diff: { diff: RunDiff; base: RunOption } | undefined;
let diffError: string | undefined;
let diffLoading = false;

const root = document.getElementById('root')!;
const send = (m: RunSummaryInMsg) => post(m);
const persist = () => vscode.setState(ui);

// ---------------------------------------------------------------------------
// Formatting (duplicated from summary.ts to keep the bundle free of node imports)

function fmtDuration(ms: number | undefined): string {
  if (ms === undefined || !isFinite(ms)) return '–';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(2) : s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rs = Math.round(s % 60);
  if (m < 60) return `${m}m ${rs}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
function fmtTime(ts: number | undefined): string {
  return ts ? new Date(ts).toLocaleString() : '–';
}
const STATUS_LABEL: Record<TaskStatus, string> = { HIT: 'Cache hit', MISS: 'Executed', FAILED: 'Failed', SKIPPED: 'Not run' };
const STATUS_ICON: Record<TaskStatus, string> = { HIT: 'database', MISS: 'play-circle', FAILED: 'error', SKIPPED: 'circle-slash' };

function statusBadge(t: TaskView): HTMLElement {
  const cls = t.status === 'HIT' ? 'hit' : t.status === 'FAILED' ? 'failed' : t.status === 'SKIPPED' ? 'skipped' : 'miss';
  return h(
    'span',
    { class: `rs-status ${cls}`, title: t.cacheSource ? `${STATUS_LABEL[t.status]} (${t.cacheSource.toLowerCase()})` : STATUS_LABEL[t.status] },
    icon(STATUS_ICON[t.status]),
    t.status === 'HIT' ? `HIT${t.cacheSource ? ` · ${t.cacheSource.toLowerCase()}` : ''}` : t.status,
  );
}

function iconButton(name: string, title: string, onclick: (e: MouseEvent) => void): HTMLElement {
  return h('button', { class: 'rs-icon-btn', title, 'aria-label': title, onclick: (e: MouseEvent) => (e.stopPropagation(), onclick(e)) }, icon(name));
}

function pkgFile(t: TaskView, rel: string): string {
  const sep = t.directory.includes('\\') ? '\\' : '/';
  return `${t.directory}${sep}${rel.replace(/\//g, sep)}`;
}

// ---------------------------------------------------------------------------
// Render

function render() {
  root.replaceChildren();
  if (!view) {
    root.append(h('div', { class: 'tc-empty' }, h('span', { class: 'codicon codicon-loading tc-spinner' }), ' Loading run summary…'));
    return;
  }
  const page = h('div', { class: 'tc-page rs-page' });
  page.append(renderHeader(view), renderKpis(view), renderTimeline(view), renderTasks(view), renderCompare(view));
  root.append(page);
}

function renderHeader(v: RunSummaryView): HTMLElement {
  const fullTurbo = v.success && v.stats.total > 0 && v.stats.cached === v.stats.total;
  const status = v.success
    ? h('span', { class: 'tc-badge success' }, icon('pass'), 'Success')
    : h('span', { class: 'tc-badge error' }, icon('error'), `Failed${v.exitCode !== undefined ? ` (exit ${v.exitCode})` : ''}`);
  const meta: Array<[string, string, string | HTMLElement]> = [
    ['calendar', 'Started', fmtTime(v.startTime)],
    ['watch', 'Ended', fmtTime(v.endTime)],
    ['clock', 'Duration', fmtDuration(v.durationMs)],
    ['debug-console', 'Exit code', String(v.exitCode ?? '–')],
  ];
  if (v.turboVersion) meta.push(['versions', 'Turbo', v.turboVersion]);
  if (v.scm?.branch || v.scm?.sha)
    meta.push(['git-branch', 'Git', h('span', null, v.scm.branch ?? '', v.scm.sha ? h('code', { class: 'rs-sha', title: v.scm.sha }, ` ${v.scm.sha.slice(0, 8)}`) : '')]);
  if (v.envMode) meta.push(['symbol-variable', 'Env mode', v.envMode]);
  if (v.user) meta.push(['account', 'User', v.user]);
  meta.push(['package', 'Packages', String(v.packages.length)]);

  return h(
    'header',
    { class: 'rs-header' },
    h(
      'div',
      { class: 'tc-header' },
      h('span', { class: `rs-title-icon ${v.success ? 'ok' : 'bad'}` }, icon(v.success ? (fullTurbo ? 'zap' : 'pass-filled') : 'error')),
      h('h1', { class: 'rs-title' }, h('code', null, v.command)),
      status,
      fullTurbo ? h('span', { class: 'tc-badge rs-fullturbo', title: 'Every task was restored from cache' }, icon('zap'), 'FULL TURBO') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'tc-btn secondary', title: 'Run this command again (with --summarize)', onclick: () => send({ type: 'rerun' }) }, icon('debug-rerun'), 'Re-run'),
      h('button', { class: 'tc-btn secondary', title: 'Open the raw summary JSON', onclick: () => send({ type: 'openJson' }) }, icon('json'), 'Open JSON'),
    ),
    h(
      'div',
      { class: 'rs-meta' },
      meta.map(([ic, label, value]) => h('div', { class: 'rs-meta-item' }, icon(ic), h('span', { class: 'tc-muted' }, `${label}:`), h('span', null, value))),
    ),
  );
}

function renderKpis(v: RunSummaryView): HTMLElement {
  const s = v.stats;
  const pct = Math.round(s.hitRate * 100);
  const tile = (ic: string, label: string, value: string, sub: string | HTMLElement, cls = '') =>
    h('div', { class: `tc-card rs-kpi ${cls}` }, h('div', { class: 'rs-kpi-label' }, icon(ic), label), h('div', { class: 'rs-kpi-value' }, value), h('div', { class: 'rs-kpi-sub tc-muted' }, sub));
  const bar = h('div', { class: 'rs-meter', title: `${pct}% cache hits` }, h('div', { class: 'rs-meter-fill', style: { width: `${pct}%` } }));
  return h(
    'section',
    { class: 'rs-kpis' },
    tile('checklist', 'Tasks', String(s.total), `${s.executed} executed · ${s.cached} cached`),
    tile('database', 'Cache hits', `${pct}%`, h('div', null, bar, h('div', null, `${s.cached} of ${s.total} tasks`)), pct === 100 ? 'good' : ''),
    tile('zap', 'Time saved', fmtDuration(s.timeSaved), s.timeSaved ? 'by restoring from cache' : 'no cache hits'),
    tile(s.failed ? 'error' : 'pass', 'Failures', String(s.failed), s.failed ? 'tasks exited non-zero' : 'all tasks succeeded', s.failed ? 'bad' : 'good'),
  );
}

// --- Timeline ---------------------------------------------------------------

let tooltipEl: HTMLElement | undefined;
function showTooltip(e: MouseEvent, content: HTMLElement) {
  if (!tooltipEl) {
    tooltipEl = h('div', { class: 'rs-tooltip', role: 'tooltip' });
    document.body.append(tooltipEl);
  }
  tooltipEl.replaceChildren(content);
  tooltipEl.style.display = 'block';
  const pad = 14;
  const r = tooltipEl.getBoundingClientRect();
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  if (x + r.width > window.innerWidth - 8) x = e.clientX - r.width - pad;
  if (y + r.height > window.innerHeight - 8) y = e.clientY - r.height - pad;
  tooltipEl.style.left = `${Math.max(4, x)}px`;
  tooltipEl.style.top = `${Math.max(4, y)}px`;
}
function hideTooltip() {
  if (tooltipEl) tooltipEl.style.display = 'none';
}

function niceStep(total: number, target = 6): number {
  const raw = total / target;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * pow) return m * pow;
  return 10 * pow;
}

function renderTimeline(v: RunSummaryView): HTMLElement {
  const tasks = v.tasks.filter((t) => t.startTime !== undefined && t.endTime !== undefined).sort((a, b) => a.startTime! - b.startTime! || a.taskId.localeCompare(b.taskId));
  const card = h('section', { class: 'tc-card rs-timeline-card' });
  const legend = h(
    'div',
    { class: 'rs-legend' },
    h('span', null, h('i', { class: 'rs-swatch hit' }), 'Cache hit'),
    h('span', null, h('i', { class: 'rs-swatch miss' }), 'Executed'),
    h('span', null, h('i', { class: 'rs-swatch failed' }), 'Failed'),
  );
  card.append(h('div', { class: 'rs-card-head' }, h('h2', null, icon('graph-line'), ' Timeline'), h('span', { class: 'spacer' }), legend));
  if (!tasks.length) {
    card.append(h('div', { class: 'tc-muted rs-pad' }, 'No task timing information in this summary.'));
    return card;
  }
  const start = Math.min(v.startTime ?? Infinity, ...tasks.map((t) => t.startTime!));
  const end = Math.max(v.endTime ?? 0, ...tasks.map((t) => t.endTime!));
  const total = Math.max(1, end - start);
  const step = niceStep(total);

  const axis = h('div', { class: 'rs-gantt-axis' });
  for (let x = 0; x <= total + 1e-6; x += step) {
    const pct = (x / total) * 100;
    if (pct > 100.5) break;
    axis.append(h('span', { class: 'rs-tick', style: { left: `${pct}%` } }, fmtDuration(x)));
  }
  const rows = h('div', { class: 'rs-gantt-rows' });
  for (const t of tasks) {
    const left = ((t.startTime! - start) / total) * 100;
    const width = ((t.endTime! - t.startTime!) / total) * 100;
    const cls = t.status === 'HIT' ? 'hit' : t.status === 'FAILED' ? 'failed' : 'miss';
    const tip = () =>
      h(
        'div',
        null,
        h('div', { class: 'rs-tip-title' }, t.taskId),
        h('div', null, statusBadge(t)),
        h('div', null, `Duration: ${fmtDuration(t.durationMs)}`),
        h('div', null, `Start: +${fmtDuration(t.startTime! - start)} · End: +${fmtDuration(t.endTime! - start)}`),
        t.status === 'HIT' && t.timeSaved ? h('div', null, `Saved: ${fmtDuration(t.timeSaved)}`) : null,
        t.exitCode !== undefined ? h('div', null, `Exit code: ${t.exitCode}`) : null,
        t.dependencies.length ? h('div', { class: 'tc-muted' }, `Depends on: ${t.dependencies.join(', ')}`) : null,
      );
    const bar = h('div', {
      class: `rs-bar ${cls}`,
      style: { left: `${left}%`, width: `max(3px, ${width}%)` },
      onmousemove: (e: MouseEvent) => showTooltip(e, tip()),
      onmouseleave: hideTooltip,
      onclick: () => focusTask(t.taskId),
    });
    const durLabel = h('span', { class: 'rs-bar-label', style: left + width > 80 ? { right: `${100 - left + 0.5}%` } : { left: `calc(${left + width}% + 4px)` } }, fmtDuration(t.durationMs));
    rows.append(
      h(
        'div',
        { class: 'rs-gantt-row' },
        h('div', { class: 'rs-gantt-label', title: t.taskId, onclick: () => focusTask(t.taskId) }, icon(STATUS_ICON[t.status], `rs-ic-${cls}`), h('span', null, t.taskId)),
        h('div', { class: 'rs-gantt-track' }, bar, durLabel),
      ),
    );
  }
  const gantt = h(
    'div',
    { class: 'rs-gantt' },
    h('div', { class: 'rs-gantt-row rs-gantt-head' }, h('div', { class: 'rs-gantt-label tc-muted' }, `${tasks.length} task${tasks.length === 1 ? '' : 's'}`), h('div', { class: 'rs-gantt-track' }, axis)),
    h('div', { class: 'rs-gantt-body', onscroll: hideTooltip }, rows),
  );
  // Vertical grid lines at every axis tick
  gantt.style.setProperty('--rs-step', `${(step / total) * 100}%`);
  card.append(gantt);
  return card;
}

function focusTask(taskId: string) {
  if (!ui.expanded.includes(taskId)) ui.expanded.push(taskId);
  if (ui.statusFilter !== 'ALL' || ui.filter) {
    ui.statusFilter = 'ALL';
    ui.filter = '';
  }
  persist();
  render();
  const row = document.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row?.classList.add('rs-flash');
  setTimeout(() => row?.classList.remove('rs-flash'), 1200);
}

// --- Tasks table ------------------------------------------------------------

const STATUS_ORDER: Record<TaskStatus, number> = { FAILED: 0, MISS: 1, HIT: 2, SKIPPED: 3 };

function sortTasks(tasks: TaskView[]): TaskView[] {
  const d = ui.dir;
  const by: Record<SortKey, (a: TaskView, b: TaskView) => number> = {
    start: (a, b) => (a.startTime ?? 0) - (b.startTime ?? 0),
    taskId: (a, b) => a.taskId.localeCompare(b.taskId),
    status: (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
    duration: (a, b) => (a.durationMs ?? -1) - (b.durationMs ?? -1),
    exitCode: (a, b) => (a.exitCode ?? -1) - (b.exitCode ?? -1),
    hash: (a, b) => a.hash.localeCompare(b.hash),
  };
  return [...tasks].sort((a, b) => by[ui.sort](a, b) * d || a.taskId.localeCompare(b.taskId));
}

function renderTasks(v: RunSummaryView): HTMLElement {
  const card = h('section', { class: 'tc-card rs-tasks-card' });
  const counts: Record<string, number> = { ALL: v.tasks.length };
  v.tasks.forEach((t) => (counts[t.status] = (counts[t.status] ?? 0) + 1));
  const chips = (['ALL', 'FAILED', 'MISS', 'HIT', 'SKIPPED'] as const)
    .filter((s) => s === 'ALL' || counts[s])
    .map((s) =>
      h(
        'button',
        {
          class: `rs-chip ${ui.statusFilter === s ? 'active' : ''}`,
          onclick: () => {
            ui.statusFilter = s;
            persist();
            render();
          },
        },
        s === 'ALL' ? 'All' : STATUS_LABEL[s],
        h('span', { class: 'rs-chip-count' }, String(counts[s])),
      ),
    );
  const search = h('input', {
    type: 'text',
    class: 'rs-search',
    placeholder: 'Filter tasks…',
    value: ui.filter,
    'aria-label': 'Filter tasks',
  }) as HTMLInputElement;
  search.addEventListener('input', () => {
    ui.filter = search.value;
    persist();
    renderTableBody();
  });
  card.append(h('div', { class: 'rs-card-head' }, h('h2', null, icon('list-flat'), ' Tasks'), h('span', { class: 'spacer' }), ...chips, search));

  const cols: Array<[SortKey | null, string, string]> = [
    [null, '', 'rs-col-toggle'],
    ['taskId', 'Task', ''],
    ['status', 'Cache', ''],
    ['duration', 'Duration', 'num'],
    ['exitCode', 'Exit', 'num'],
    ['hash', 'Hash', ''],
    [null, '', 'rs-col-actions'],
  ];
  const thead = h(
    'thead',
    null,
    h(
      'tr',
      null,
      cols.map(([key, label, cls]) => {
        if (!key) return h('th', { class: cls });
        const active = ui.sort === key;
        return h(
          'th',
          {
            class: `${cls} sortable ${active ? 'active' : ''}`,
            'aria-sort': active ? (ui.dir === 1 ? 'ascending' : 'descending') : 'none',
            onclick: () => {
              if (ui.sort === key) ui.dir = ui.dir === 1 ? -1 : 1;
              else {
                ui.sort = key;
                ui.dir = key === 'duration' ? -1 : 1;
              }
              persist();
              render();
            },
          },
          label,
          active ? icon(ui.dir === 1 ? 'triangle-up' : 'triangle-down', 'rs-sort-ic') : null,
        );
      }),
    ),
  );
  const tbody = h('tbody', { id: 'rs-tbody' });
  const table = h('table', { class: 'tc-table rs-table' }, thead, tbody);
  card.append(h('div', { class: 'rs-table-wrap' }, table));
  queueMicrotask(renderTableBody);
  return card;
}

function renderTableBody() {
  const tbody = document.getElementById('rs-tbody');
  if (!tbody || !view) return;
  const q = ui.filter.trim().toLowerCase();
  const tasks = sortTasks(view.tasks).filter(
    (t) => (ui.statusFilter === 'ALL' || t.status === ui.statusFilter) && (!q || t.taskId.toLowerCase().includes(q) || t.hash.includes(q)),
  );
  tbody.replaceChildren();
  if (!tasks.length) {
    tbody.append(h('tr', null, h('td', { colspan: '7', class: 'tc-muted rs-pad' }, 'No tasks match the current filter.')));
    return;
  }
  for (const t of tasks) {
    const open = ui.expanded.includes(t.taskId);
    const toggle = () => {
      ui.expanded = open ? ui.expanded.filter((x) => x !== t.taskId) : [...ui.expanded, t.taskId];
      persist();
      renderTableBody();
    };
    const row = h(
      'tr',
      { class: `rs-row ${open ? 'open' : ''} ${t.status === 'FAILED' ? 'failed' : ''}`, 'data-task': t.taskId, onclick: toggle, tabindex: '0', 'aria-expanded': String(open) },
      h('td', { class: 'rs-col-toggle' }, icon(open ? 'chevron-down' : 'chevron-right')),
      h('td', null, h('span', { class: 'rs-task-id' }, h('span', { class: 'tc-muted' }, `${t.package}#`), t.task)),
      h('td', null, statusBadge(t)),
      h('td', { class: 'num' }, fmtDuration(t.durationMs), t.status === 'HIT' && t.timeSaved ? h('div', { class: 'tc-muted rs-small' }, `saved ${fmtDuration(t.timeSaved)}`) : null),
      h('td', { class: `num ${t.exitCode ? 'rs-bad' : ''}` }, t.exitCode === undefined ? '–' : String(t.exitCode)),
      h('td', null, h('code', { class: 'rs-hash', title: t.hash }, t.hash)),
      h(
        'td',
        { class: 'rs-col-actions' },
        iconButton('output', 'Open task log', () => send({ type: 'openLog', taskId: t.taskId })),
        iconButton('git-merge', 'Show in task graph', () => executeCommand('turboConsole.showTaskGraphForTask', t.taskId)),
      ),
    );
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
    tbody.append(row);
    if (open) tbody.append(h('tr', { class: 'rs-details-row' }, h('td', { colspan: '7' }, renderDetails(t))));
  }
}

function section(title: string, ic: string, body: Node | string | null, count?: number): HTMLElement | null {
  if (body === null) return null;
  return h('div', { class: 'rs-detail' }, h('h3', null, icon(ic), ` ${title}`, count !== undefined ? h('span', { class: 'tc-badge' }, String(count)) : null), body);
}

function chipList(items: string[], onclick?: (s: string) => void): HTMLElement {
  if (!items.length) return h('span', { class: 'tc-muted' }, 'none');
  return h(
    'div',
    { class: 'rs-chips' },
    items.map((s) => (onclick ? h('a', { class: 'rs-tag link', onclick: () => onclick(s), title: 'Show this task' }, s) : h('span', { class: 'rs-tag' }, s))),
  );
}

function renderDetails(t: TaskView): HTMLElement {
  const inputs = Object.entries(t.inputs).sort(([a], [b]) => a.localeCompare(b));
  const envAll = [
    ...t.env.configured.map((e) => ['configured', e]),
    ...t.env.inferred.map((e) => ['inferred', e]),
    ...t.env.passthrough.map((e) => ['passthrough', e]),
  ];
  const known = new Set(view?.tasks.map((x) => x.taskId));
  const jump = (id: string) => (known.has(id) ? focusTask(id) : executeCommand('turboConsole.showTaskGraphForTask', id));
  const inputsTable =
    inputs.length === 0
      ? h('span', { class: 'tc-muted' }, 'none')
      : h(
          'div',
          { class: 'rs-scroll' },
          h(
            'table',
            { class: 'rs-kv' },
            h(
              'tbody',
              null,
              inputs.map(([file, hash]) =>
                h('tr', null, h('td', null, h('a', { onclick: () => openFile(pkgFile(t, file)), title: pkgFile(t, file) }, file)), h('td', null, h('code', { class: 'rs-hash' }, hash.slice(0, 12)))),
              ),
            ),
          ),
        );
  return h(
    'div',
    { class: 'rs-details' },
    h(
      'div',
      { class: 'rs-details-actions' },
      h('button', { class: 'tc-btn secondary', onclick: () => send({ type: 'openLog', taskId: t.taskId }) }, icon('output'), 'Open log'),
      h('button', { class: 'tc-btn secondary', onclick: () => executeCommand('turboConsole.showTaskGraphForTask', t.taskId) }, icon('git-merge'), 'Show in task graph'),
      h('button', { class: 'tc-btn secondary', onclick: () => send({ type: 'revealDir', taskId: t.taskId }) }, icon('folder-opened'), 'Reveal package'),
    ),
    t.error ? h('div', { class: 'rs-error' }, icon('error'), h('span', null, t.error)) : null,
    h(
      'div',
      { class: 'rs-details-grid' },
      section('Command', 'terminal', t.command ? h('code', { class: 'rs-block' }, t.command) : h('span', { class: 'tc-muted' }, 'no script (task not defined in package.json)')),
      section(
        'Hashes',
        'key',
        h(
          'table',
          { class: 'rs-kv' },
          h(
            'tbody',
            null,
            h('tr', null, h('td', null, 'Task hash'), h('td', null, h('code', null, t.hash))),
            t.hashOfExternalDependencies ? h('tr', null, h('td', null, 'External deps'), h('td', null, h('code', null, t.hashOfExternalDependencies))) : null,
            t.framework ? h('tr', null, h('td', null, 'Framework'), h('td', null, t.framework)) : null,
          ),
        ),
      ),
      section('Dependencies', 'arrow-left', chipList(t.dependencies, jump), t.dependencies.length),
      section('Dependents', 'arrow-right', chipList(t.dependents, jump), t.dependents.length),
      section('Inputs', 'files', inputsTable, inputs.length),
      section(
        'Outputs',
        'output',
        h(
          'div',
          null,
          h('div', { class: 'rs-sub' }, 'Globs'),
          chipList(t.outputs),
          h('div', { class: 'rs-sub' }, 'Cached files'),
          t.expandedOutputs.length
            ? h('div', { class: 'rs-scroll' }, h('ul', { class: 'rs-list' }, t.expandedOutputs.map((f) => h('li', null, h('code', null, f)))))
            : h('span', { class: 'tc-muted' }, 'none'),
        ),
        t.expandedOutputs.length,
      ),
      section(
        'Environment variables',
        'symbol-variable',
        envAll.length || t.env.specified.length
          ? h(
              'div',
              null,
              t.env.specified.length ? h('div', null, h('div', { class: 'rs-sub' }, 'Declared'), chipList(t.env.specified)) : null,
              envAll.length
                ? h(
                    'table',
                    { class: 'rs-kv' },
                    h(
                      'tbody',
                      null,
                      envAll.map(([kind, e]) => {
                        const i = e.indexOf('=');
                        return h('tr', null, h('td', null, h('code', null, i < 0 ? e : e.slice(0, i))), h('td', { class: 'tc-muted' }, kind), h('td', null, h('code', { class: 'rs-hash', title: 'Hash of value' }, i < 0 ? '' : e.slice(i + 1).slice(0, 12))));
                      }),
                    ),
                  )
                : null,
            )
          : h('span', { class: 'tc-muted' }, 'none'),
        envAll.length,
      ),
      section('Resolved task definition', 'settings', h('pre', { class: 'rs-pre' }, JSON.stringify(t.definition, null, 2))),
    ),
  );
}

// --- Compare ----------------------------------------------------------------

function renderCompare(v: RunSummaryView): HTMLElement {
  const card = h('section', { class: 'tc-card rs-compare-card' });
  const head = h('div', { class: 'rs-card-head' }, h('h2', null, icon('diff'), ' Compare with another run'), h('span', { class: 'spacer' }));
  card.append(head);
  if (!others.length) {
    card.append(h('div', { class: 'tc-muted rs-pad' }, 'No other run summaries in .turbo/runs to compare with.'));
    return card;
  }
  const select = h(
    'select',
    { class: 'rs-select', 'aria-label': 'Run to compare with' },
    h('option', { value: '' }, 'Select a run…'),
    others.map((o) => h('option', { value: o.path, selected: o.path === ui.compare }, o.label)),
  ) as HTMLSelectElement;
  select.addEventListener('change', () => {
    ui.compare = select.value || undefined;
    persist();
    requestDiff();
  });
  head.append(select);
  if (diffLoading) card.append(h('div', { class: 'tc-muted rs-pad' }, h('span', { class: 'codicon codicon-loading tc-spinner' }), ' Comparing…'));
  else if (diffError) card.append(h('div', { class: 'rs-error' }, icon('error'), diffError));
  else if (diff && ui.compare) card.append(renderDiff(diff.diff, diff.base, v));
  else card.append(h('div', { class: 'tc-muted rs-pad' }, 'Pick a run to see which task hashes, inputs and environment variables changed between the two runs.'));
  return card;
}

function changeIcon(c: 'added' | 'removed' | 'modified'): HTMLElement {
  return icon(c === 'added' ? 'diff-added' : c === 'removed' ? 'diff-removed' : 'diff-modified', `rs-diff-${c}`);
}

function renderDiff(d: RunDiff, base: RunOption, v: RunSummaryView): HTMLElement {
  const wrap = h('div', { class: 'rs-diff' });
  const olderIsBase = d.baseId === base.id;
  wrap.append(
    h(
      'div',
      { class: 'tc-muted rs-pad-s' },
      olderIsBase ? 'Changes from the selected (older) run to this run.' : 'Changes from this run to the selected (newer) run.',
    ),
    h(
      'div',
      { class: 'rs-row-chips' },
      h('span', { class: 'tc-badge warning' }, `${d.counts.changed} changed hash`),
      h('span', { class: 'tc-badge' }, `${d.counts.unchanged} unchanged`),
      d.counts.added ? h('span', { class: 'tc-badge success' }, `${d.counts.added} only in newer`) : null,
      d.counts.removed ? h('span', { class: 'tc-badge error' }, `${d.counts.removed} only in older`) : null,
      d.globalExternalDepsChanged ? h('span', { class: 'tc-badge warning' }, 'global external deps changed') : null,
    ),
  );
  if (d.globalInputs.length) {
    wrap.append(h('div', { class: 'rs-sub' }, 'Global inputs'), h('ul', { class: 'rs-list' }, d.globalInputs.map((c) => h('li', null, changeIcon(c.change), ' ', h('code', null, c.file), h('span', { class: 'tc-muted' }, ` ${c.change}`)))));
  }
  const relevant = d.tasks.filter((t) => t.kind !== 'unchanged');
  if (!relevant.length) {
    wrap.append(h('div', { class: 'rs-pad' }, icon('pass', 'rs-ic-hit'), ' All task hashes are identical.'));
    return wrap;
  }
  const tbody = h('tbody');
  for (const t of relevant) {
    const reasons: HTMLElement[] = [];
    if (t.kind === 'added') reasons.push(h('span', { class: 'tc-muted' }, 'task only in newer run'));
    if (t.kind === 'removed') reasons.push(h('span', { class: 'tc-muted' }, 'task only in older run'));
    if (t.inputs.length) reasons.push(h('span', null, `${t.inputs.length} input file${t.inputs.length === 1 ? '' : 's'}`));
    if (t.envChanges.length) reasons.push(h('span', null, `${t.envChanges.length} env var${t.envChanges.length === 1 ? '' : 's'}`));
    if (t.externalDepsChanged) reasons.push(h('span', null, 'external dependencies'));
    if (t.commandChanged) reasons.push(h('span', null, 'command'));
    if (t.definitionChanged) reasons.push(h('span', null, 'task definition'));
    if (t.kind === 'changed' && !reasons.length) reasons.push(h('span', { class: 'tc-muted' }, 'upstream dependency hash / global hash'));
    const details =
      t.inputs.length || t.envChanges.length
        ? h(
            'details',
            { class: 'rs-diff-details' },
            h('summary', null, 'Details'),
            h('ul', { class: 'rs-list' }, [
              ...t.inputs.map((c) => h('li', null, changeIcon(c.change), ' ', h('code', null, c.file))),
              ...t.envChanges.map((c) => h('li', null, changeIcon(c.change), ' env ', h('code', null, c.file))),
            ]),
          )
        : null;
    const inThis = v.tasks.some((x) => x.taskId === t.taskId);
    tbody.append(
      h(
        'tr',
        null,
        h('td', null, inThis ? h('a', { onclick: () => focusTask(t.taskId) }, t.taskId) : t.taskId),
        h(
          'td',
          null,
          h('code', { class: 'rs-hash' }, t.hashBefore ?? '–'),
          ' → ',
          h('code', { class: 'rs-hash' }, t.hashAfter ?? '–'),
        ),
        h('td', null, `${t.statusBefore ?? '–'} → ${t.statusAfter ?? '–'}`),
        h('td', { class: 'num' }, `${fmtDuration(t.durationBefore)} → ${fmtDuration(t.durationAfter)}`),
        h('td', null, h('div', { class: 'rs-reasons' }, reasons), details),
      ),
    );
  }
  wrap.append(
    h(
      'div',
      { class: 'rs-table-wrap' },
      h(
        'table',
        { class: 'tc-table rs-table' },
        h('thead', null, h('tr', null, h('th', null, 'Task'), h('th', null, 'Hash'), h('th', null, 'Cache'), h('th', { class: 'num' }, 'Duration'), h('th', null, 'What changed'))),
        tbody,
      ),
    ),
  );
  return wrap;
}

function requestDiff() {
  diff = undefined;
  diffError = undefined;
  diffLoading = !!ui.compare;
  if (ui.compare) send({ type: 'compare', path: ui.compare });
  render();
}

// ---------------------------------------------------------------------------

onMessage<RunSummaryOutMsg>((msg) => {
  switch (msg.type) {
    case 'summary': {
      const first = !view;
      view = msg.view;
      others = msg.others;
      if (ui.compare && !others.some((o) => o.path === ui.compare)) ui.compare = undefined;
      if (first && !ui.compare && msg.defaultCompare) ui.compare = msg.defaultCompare;
      persist();
      if (ui.compare) requestDiff();
      else render();
      break;
    }
    case 'diff':
      diff = { diff: msg.diff, base: msg.base };
      diffLoading = false;
      render();
      break;
    case 'diffError':
      diffError = msg.message;
      diffLoading = false;
      render();
      break;
    case 'error':
      root.replaceChildren(h('div', { class: 'tc-empty' }, icon('error'), ' ', msg.message));
      break;
  }
});

window.addEventListener('scroll', hideTooltip, { passive: true });
render();
ready();

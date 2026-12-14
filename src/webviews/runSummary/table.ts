// Filterable, sortable tasks table for the Run Summary webview.
import { formatDuration as fmtDuration } from '../../features/cache/format';
import type { RunSummaryInMsg } from '../../features/cache/runSummaryProtocol';
import type { RunSummaryView, TaskStatus, TaskView } from '../../features/cache/summary';
import { executeCommand, h, icon } from '../shared/vscode';
import { renderDetails } from './details';
import { filterTasks, type RunSummaryState, type SortKey, STATUS_LABEL, sortTasks } from './state';
import { iconButton, statusBadge } from './ui';

export interface TableCallbacks {
  send: (m: RunSummaryInMsg) => void;
  persist: () => void;
  onRender: () => void;
  onFocusTask: (taskId: string) => void;
}

const COLUMNS: Array<[SortKey | null, string, string]> = [
  [null, '', 'rs-col-toggle'],
  ['taskId', 'Task', ''],
  ['status', 'Cache', ''],
  ['duration', 'Duration', 'num'],
  ['exitCode', 'Exit', 'num'],
  ['hash', 'Hash', ''],
  [null, '', 'rs-col-actions'],
];

const STATUS_FILTERS: ReadonlyArray<TaskStatus | 'ALL'> = ['ALL', 'FAILED', 'MISS', 'HIT', 'SKIPPED'];

function countByStatus(tasks: TaskView[]): Record<string, number> {
  const counts: Record<string, number> = { ALL: tasks.length };
  for (const t of tasks) counts[t.status] = (counts[t.status] ?? 0) + 1;
  return counts;
}

function renderSortHeaderCell(col: [SortKey | null, string, string], state: RunSummaryState, cb: TableCallbacks): HTMLElement {
  const [key, label, cls] = col;
  if (!key) return h('th', { class: cls });
  const active = state.ui.sort === key;
  const sortOrder = state.ui.dir === 1 ? 'ascending' : 'descending';
  return h(
    'th',
    {
      class: `${cls} sortable ${active ? 'active' : ''}`,
      'aria-sort': active ? sortOrder : 'none',
      onclick: () => {
        if (state.ui.sort === key) state.ui.dir = state.ui.dir === 1 ? -1 : 1;
        else {
          state.ui.sort = key;
          state.ui.dir = key === 'duration' ? -1 : 1;
        }
        cb.persist();
        cb.onRender();
      },
    },
    label,
    active ? icon(state.ui.dir === 1 ? 'triangle-up' : 'triangle-down', 'rs-sort-ic') : null,
  );
}

function renderTaskRow(t: TaskView, open: boolean, onToggle: () => void, cb: TableCallbacks): HTMLElement {
  const savedBadge = t.status === 'HIT' && t.timeSaved ? h('div', { class: 'tc-muted rs-small' }, `saved ${fmtDuration(t.timeSaved)}`) : null;
  const exitText = t.exitCode === undefined ? '–' : String(t.exitCode);
  const row = h(
    'tr',
    {
      class: `rs-row ${open ? 'open' : ''} ${t.status === 'FAILED' ? 'failed' : ''}`,
      'data-task': t.taskId,
      onclick: onToggle,
      tabindex: '0',
      'aria-expanded': String(open),
    },
    h('td', { class: 'rs-col-toggle' }, icon(open ? 'chevron-down' : 'chevron-right')),
    h('td', null, h('span', { class: 'rs-task-id' }, h('span', { class: 'tc-muted' }, `${t.package}#`), t.task)),
    h('td', null, statusBadge(t)),
    h('td', { class: 'num' }, fmtDuration(t.durationMs), savedBadge),
    h('td', { class: `num ${t.exitCode ? 'rs-bad' : ''}` }, exitText),
    h('td', null, h('code', { class: 'rs-hash', title: t.hash }, t.hash)),
    h(
      'td',
      { class: 'rs-col-actions' },
      iconButton('output', 'Open task log', () => cb.send({ type: 'openLog', taskId: t.taskId })),
      iconButton('git-merge', 'Show in task graph', () => executeCommand('turboPilot.showTaskGraphForTask', t.taskId)),
    ),
  );
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggle();
    }
  });
  return row;
}

function renderTableBody(tbody: HTMLElement, state: RunSummaryState, cb: TableCallbacks): void {
  if (!state.view) return;
  const tasks = filterTasks(sortTasks(state.view.tasks, state.ui.sort, state.ui.dir), state.ui.statusFilter, state.ui.filter);
  tbody.replaceChildren();
  if (!tasks.length) {
    tbody.append(h('tr', null, h('td', { colspan: '7', class: 'tc-muted rs-pad' }, 'No tasks match the current filter.')));
    return;
  }
  const knownTaskIds = new Set(state.view.tasks.map((x) => x.taskId));
  for (const t of tasks) {
    const open = state.ui.expanded.includes(t.taskId);
    const toggle = () => {
      state.ui.expanded = open ? state.ui.expanded.filter((x) => x !== t.taskId) : [...state.ui.expanded, t.taskId];
      cb.persist();
      renderTableBody(tbody, state, cb);
    };
    tbody.append(renderTaskRow(t, open, toggle, cb));
    if (open) tbody.append(h('tr', { class: 'rs-details-row' }, h('td', { colspan: '7' }, renderDetails(t, knownTaskIds, cb))));
  }
}

export function renderTasks(v: RunSummaryView, state: RunSummaryState, cb: TableCallbacks): HTMLElement {
  const card = h('section', { class: 'tc-card rs-tasks-card' });
  const counts = countByStatus(v.tasks);
  const chips = STATUS_FILTERS.filter((s) => s === 'ALL' || counts[s]).map((s) =>
    h(
      'button',
      {
        class: `rs-chip ${state.ui.statusFilter === s ? 'active' : ''}`,
        onclick: () => {
          state.ui.statusFilter = s;
          cb.persist();
          cb.onRender();
        },
      },
      s === 'ALL' ? 'All' : STATUS_LABEL[s],
      h('span', { class: 'rs-chip-count' }, String(counts[s])),
    ),
  );

  const tbody = h('tbody', { id: 'rs-tbody' });
  const search = h('input', {
    type: 'text',
    class: 'rs-search',
    placeholder: 'Filter tasks…',
    value: state.ui.filter,
    'aria-label': 'Filter tasks',
  }) as HTMLInputElement;
  search.addEventListener('input', () => {
    state.ui.filter = search.value;
    cb.persist();
    renderTableBody(tbody, state, cb);
  });

  card.append(h('div', { class: 'rs-card-head' }, h('h2', null, icon('list-flat'), ' Tasks'), h('span', { class: 'spacer' }), ...chips, search));
  const thead = h('thead', null, h('tr', null, COLUMNS.map((col) => renderSortHeaderCell(col, state, cb))));
  const table = h('table', { class: 'tc-table rs-table' }, thead, tbody);
  card.append(h('div', { class: 'rs-table-wrap' }, table));
  renderTableBody(tbody, state, cb);
  return card;
}

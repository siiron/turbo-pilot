// Run comparison selector and diff table for the Run Summary webview.
import { formatDuration as fmtDuration } from '../../features/cache/format';
import type { RunOption } from '../../features/cache/runSummaryProtocol';
import type { InputChange, RunDiff, RunSummaryView, TaskDiff } from '../../features/cache/summary';
import { h, icon } from '../shared/vscode';
import { describeTaskDiffReasons, type RunSummaryState } from './state';

export interface CompareCallbacks {
  persist: () => void;
  onRequestDiff: () => void;
  onFocusTask: (taskId: string) => void;
}

const CHANGE_ICON: Record<InputChange['change'], string> = {
  added: 'diff-added',
  removed: 'diff-removed',
  modified: 'diff-modified',
};

function changeIcon(c: InputChange['change']): HTMLElement {
  return icon(CHANGE_ICON[c], `rs-diff-${c}`);
}

function renderDiffTaskDetails(t: TaskDiff): HTMLElement | null {
  if (!t.inputs.length && !t.envChanges.length) return null;
  return h(
    'details',
    { class: 'rs-diff-details' },
    h('summary', null, 'Details'),
    h('ul', { class: 'rs-list' }, [
      ...t.inputs.map((c) => h('li', null, changeIcon(c.change), ' ', h('code', null, c.file))),
      ...t.envChanges.map((c) => h('li', null, changeIcon(c.change), ' env ', h('code', null, c.file))),
    ]),
  );
}

function renderDiffRow(t: TaskDiff, knownTaskIds: Set<string>, onFocusTask: (taskId: string) => void): HTMLElement {
  const reasons = describeTaskDiffReasons(t).map((r) => h('span', r.muted ? { class: 'tc-muted' } : null, r.text));
  const taskCell = knownTaskIds.has(t.taskId) ? h('a', { onclick: () => onFocusTask(t.taskId) }, t.taskId) : t.taskId;
  return h(
    'tr',
    null,
    h('td', null, taskCell),
    h('td', null, h('code', { class: 'rs-hash' }, t.hashBefore ?? '–'), ' → ', h('code', { class: 'rs-hash' }, t.hashAfter ?? '–')),
    h('td', null, `${t.statusBefore ?? '–'} → ${t.statusAfter ?? '–'}`),
    h('td', { class: 'num' }, `${fmtDuration(t.durationBefore)} → ${fmtDuration(t.durationAfter)}`),
    h('td', null, h('div', { class: 'rs-reasons' }, reasons), renderDiffTaskDetails(t)),
  );
}

function renderDiffHeader(d: RunDiff, base: RunOption): HTMLElement[] {
  const olderIsBase = d.baseId === base.id;
  const directionNote = olderIsBase ? 'Changes from the selected (older) run to this run.' : 'Changes from this run to the selected (newer) run.';
  return [
    h('div', { class: 'tc-muted rs-pad-s' }, directionNote),
    h(
      'div',
      { class: 'rs-row-chips' },
      h('span', { class: 'tc-badge warning' }, `${d.counts.changed} changed hash`),
      h('span', { class: 'tc-badge' }, `${d.counts.unchanged} unchanged`),
      d.counts.added ? h('span', { class: 'tc-badge success' }, `${d.counts.added} only in newer`) : null,
      d.counts.removed ? h('span', { class: 'tc-badge error' }, `${d.counts.removed} only in older`) : null,
      d.globalExternalDepsChanged ? h('span', { class: 'tc-badge warning' }, 'global external deps changed') : null,
    ),
  ];
}

function renderDiff(d: RunDiff, base: RunOption, v: RunSummaryView, onFocusTask: (taskId: string) => void): HTMLElement {
  const wrap = h('div', { class: 'rs-diff' }, ...renderDiffHeader(d, base));
  if (d.globalInputs.length) {
    wrap.append(
      h('div', { class: 'rs-sub' }, 'Global inputs'),
      h('ul', { class: 'rs-list' }, d.globalInputs.map((c) => h('li', null, changeIcon(c.change), ' ', h('code', null, c.file), h('span', { class: 'tc-muted' }, ` ${c.change}`)))),
    );
  }
  const relevant = d.tasks.filter((t) => t.kind !== 'unchanged');
  if (!relevant.length) {
    wrap.append(h('div', { class: 'rs-pad' }, icon('pass', 'rs-ic-hit'), ' All task hashes are identical.'));
    return wrap;
  }
  const knownTaskIds = new Set(v.tasks.map((x) => x.taskId));
  const tbody = h('tbody', null, relevant.map((t) => renderDiffRow(t, knownTaskIds, onFocusTask)));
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

function renderCompareBody(v: RunSummaryView, state: RunSummaryState, onFocusTask: (taskId: string) => void): HTMLElement {
  if (state.diffLoading) return h('div', { class: 'tc-muted rs-pad' }, h('span', { class: 'codicon codicon-loading tc-spinner' }), ' Comparing…');
  if (state.diffError) return h('div', { class: 'rs-error' }, icon('error'), state.diffError);
  if (state.diff && state.ui.compare) return renderDiff(state.diff.diff, state.diff.base, v, onFocusTask);
  return h('div', { class: 'tc-muted rs-pad' }, 'Pick a run to see which task hashes, inputs and environment variables changed between the two runs.');
}

export function renderCompare(v: RunSummaryView, state: RunSummaryState, cb: CompareCallbacks): HTMLElement {
  const card = h('section', { class: 'tc-card rs-compare-card' });
  const head = h('div', { class: 'rs-card-head' }, h('h2', null, icon('diff'), ' Compare with another run'), h('span', { class: 'spacer' }));
  card.append(head);
  if (!state.others.length) {
    card.append(h('div', { class: 'tc-muted rs-pad' }, 'No other run summaries in .turbo/runs to compare with.'));
    return card;
  }
  const select = h(
    'select',
    { class: 'rs-select', 'aria-label': 'Run to compare with' },
    h('option', { value: '' }, 'Select a run…'),
    state.others.map((o) => h('option', { value: o.path, selected: o.path === state.ui.compare }, o.label)),
  ) as HTMLSelectElement;
  select.addEventListener('change', () => {
    state.ui.compare = select.value || undefined;
    cb.persist();
    cb.onRequestDiff();
  });
  head.append(select);
  card.append(renderCompareBody(v, state, cb.onFocusTask));
  return card;
}

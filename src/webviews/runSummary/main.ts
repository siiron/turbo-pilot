// Run Summary webview entry point: header, KPIs, Gantt timeline, sortable task table, details, run comparison.
import type { RunSummaryInMsg, RunSummaryOutMsg } from '../../features/cache/runSummaryProtocol';
import { h, icon, onMessage, post, ready, vscode } from '../shared/vscode';
import { renderCompare } from './compare';
import { renderHeader, renderKpis } from './header';
import { createRunSummaryState, type UiState } from './state';
import { renderTasks } from './table';
import { hideTooltip, renderTimeline } from './timeline';
import './style.css';

const state = createRunSummaryState(vscode.getState<UiState>());
const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');
const root: HTMLElement = rootEl;

const send = (m: RunSummaryInMsg) => post(m);
const persist = () => vscode.setState(state.ui);

function render(): void {
  root.replaceChildren();
  const v = state.view;
  if (!v) {
    root.append(h('div', { class: 'tc-empty' }, h('span', { class: 'codicon codicon-loading tc-spinner' }), ' Loading run summary…'));
    return;
  }
  const page = h('div', { class: 'tc-page rs-page' });
  page.append(
    renderHeader(v, send),
    renderKpis(v),
    renderTimeline(v, focusTask),
    renderTasks(v, state, { send, persist, onRender: render, onFocusTask: focusTask }),
    renderCompare(v, state, { persist, onRequestDiff: requestDiff, onFocusTask: focusTask }),
  );
  root.append(page);
}

function focusTask(taskId: string): void {
  if (!state.ui.expanded.includes(taskId)) state.ui.expanded.push(taskId);
  if (state.ui.statusFilter !== 'ALL' || state.ui.filter) {
    state.ui.statusFilter = 'ALL';
    state.ui.filter = '';
  }
  persist();
  render();
  const row = document.querySelector(`[data-task="${CSS.escape(taskId)}"]`);
  row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  row?.classList.add('rs-flash');
  setTimeout(() => row?.classList.remove('rs-flash'), 1200);
}

function requestDiff(): void {
  state.diff = undefined;
  state.diffError = undefined;
  state.diffLoading = !!state.ui.compare;
  if (state.ui.compare) send({ type: 'compare', path: state.ui.compare });
  render();
}

function handleSummaryMessage(msg: Extract<RunSummaryOutMsg, { type: 'summary' }>): void {
  const first = !state.view;
  state.view = msg.view;
  state.others = msg.others;
  if (state.ui.compare && !state.others.some((o) => o.path === state.ui.compare)) state.ui.compare = undefined;
  if (first && !state.ui.compare && msg.defaultCompare) state.ui.compare = msg.defaultCompare;
  persist();
  if (state.ui.compare) requestDiff();
  else render();
}

onMessage<RunSummaryOutMsg>((msg) => {
  switch (msg.type) {
    case 'summary':
      handleSummaryMessage(msg);
      break;
    case 'diff':
      state.diff = { diff: msg.diff, base: msg.base };
      state.diffLoading = false;
      render();
      break;
    case 'diffError':
      state.diffError = msg.message;
      state.diffLoading = false;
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

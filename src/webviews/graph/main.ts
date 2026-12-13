// Graph webview entry point: mounts layout, wires actions, canvas, views, and host messages.
import type { GraphHostMessage, GraphMode, GraphWebviewMessage } from '../../features/graph/protocol';
import { h, icon, onMessage, post, ready, vscode } from '../shared/vscode';
import { createGraphCanvas } from './canvas';
import { renderBanner, renderLegend, renderOverlay, renderToolbar } from './chrome';
import { renderDetails } from './details';
import { createSidebarView } from './sidebar';
import { createGraphState, exportPngFilename, type GraphActions, pruneUiForWorkspace, type UiState } from './state';
import { readTheme } from './theme';
import './style.css';

// ------------------------------------------------------------------------------------------------
// State & layout skeleton

const state = createGraphState(readTheme(), vscode.getState<{ ui?: Partial<UiState> }>()?.ui);

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

const app = h('div', { class: 'gv-app' });
const sidebarEl = h('aside', { class: 'gv-sidebar' });
const mainEl = h('main', { class: 'gv-main' });
const cyEl = h('div', { id: 'gv-cy' });
const toolbarEl = h('div', { class: 'gv-toolbar' });
const bannerEl = h('div', { class: 'gv-banner' });
const legendEl = h('div', { class: 'gv-legend' });
const overlayEl = h('div', { class: 'gv-overlay' });
const detailsEl = h('div', { class: 'gv-details hidden' });
const sidebarToggle = h('button', { class: 'gv-icon-btn gv-sidebar-toggle', title: 'Toggle sidebar' }, icon('layout-sidebar-left'));

mainEl.append(cyEl, sidebarToggle, bannerEl, toolbarEl, legendEl, overlayEl, detailsEl);
app.append(sidebarEl, mainEl);
root.append(app);
app.classList.toggle('collapsed', state.ui.sidebarCollapsed);

// ------------------------------------------------------------------------------------------------
// Canvas, chrome & actions

function save() {
  vscode.setState({ ui: state.ui });
}

function send(msg: GraphWebviewMessage) {
  post(msg);
}

function renderGraph(forceLayout = false) {
  canvas.sync(forceLayout);
  renderOverlay(overlayEl, state, canvas.hasNodes(), actions);
  renderBanner(bannerEl, state, actions);
  renderLegend(legendEl, state, canvas.hasElements());
  renderDetails(detailsEl, state, actions);
}

function applyAffected() {
  state.applyAffectedWhenLoaded = false;
  if (state.affected.status !== 'ok' || !state.graph) return;
  const names = new Set(state.affected.value.map((a) => a.name));
  state.ui.showAffected = true;
  state.ui.focus = undefined;
  state.ui.trace = undefined;
  state.ui.hidden = state.graph.packages.map((p) => p.name).filter((n) => !names.has(n));
  if (names.has('//')) state.ui.showRoot = true;
  save();
  actions.renderAll();
}

function showToast(text: string) {
  state.toast = text;
  actions.renderBanner();
  setTimeout(() => {
    state.toast = undefined;
    actions.renderBanner();
  }, 3500);
}

const actions: GraphActions = {
  send,
  save,
  renderAll() {
    sidebarView.renderSidebar();
    renderToolbar(toolbarEl, state, actions);
    renderGraph();
  },
  renderGraph,
  renderSidebar: () => sidebarView.renderSidebar(),
  renderToolbar: () => renderToolbar(toolbarEl, state, actions),
  renderPackageList: () => sidebarView.renderPackageList(),
  renderBanner: () => renderBanner(bannerEl, state, actions),
  select(id: string | undefined, centerNode = false) {
    state.selected = id;
    canvas.applySelection();
    if (id && centerNode) canvas.centerOn(id);
    renderDetails(detailsEl, state, actions);
    if (state.ui.mode === 'packages') sidebarView.renderPackageList();
  },
  setMode(mode: GraphMode) {
    if (state.ui.mode === mode) return;
    state.ui.mode = mode;
    state.selected = undefined;
    save();
    actions.renderAll();
    if (mode === 'tasks' && state.taskGraph.status === 'idle' && state.ui.taskSelection.length) actions.loadTaskGraph();
  },
  setDirection(dir: 'TB' | 'LR') {
    if (state.ui.direction === dir) return;
    state.ui.direction = dir;
    save();
    actions.renderToolbar();
    actions.renderSidebar();
    renderGraph(true);
  },
  setHidden(hidden: string[]) {
    state.ui.hidden = hidden;
    state.ui.focus = undefined;
    state.ui.trace = undefined;
    save();
    sidebarView.renderPackageList();
    renderGraph();
  },
  toggleHidden(name: string, hide: boolean) {
    const set = new Set(state.ui.hidden);
    if (hide) set.add(name);
    else set.delete(name);
    actions.setHidden([...set]);
  },
  selectAll() {
    state.ui.showAffected = false;
    actions.setHidden([]);
    actions.renderSidebar();
  },
  setFocus(name: string | undefined) {
    state.ui.mode = 'packages';
    state.ui.trace = undefined;
    state.ui.focus = name
      ? { name, depth: state.ui.focusDepth, includeDependencies: state.ui.focusDeps, includeDependents: state.ui.focusDependents }
      : undefined;
    if (name) state.selected = name;
    save();
    actions.renderAll();
    if (name) setTimeout(() => actions.select(name, true), 0);
  },
  updateFocusOptions() {
    if (state.ui.focus) {
      state.ui.focus = {
        ...state.ui.focus,
        depth: state.ui.focusDepth,
        includeDependencies: state.ui.focusDeps,
        includeDependents: state.ui.focusDependents,
      };
    }
    save();
    renderGraph();
    actions.renderBanner();
  },
  clearTrace() {
    state.ui.trace = undefined;
    save();
    actions.renderSidebar();
    renderGraph();
  },
  clearAffected() {
    state.ui.showAffected = false;
    actions.setHidden([]);
    actions.renderSidebar();
  },
  showAffected(force = false) {
    state.ui.mode = 'packages';
    state.applyAffectedWhenLoaded = true;
    if (state.affected.status === 'ok' && !force) {
      applyAffected();
      return;
    }
    send({ type: 'loadAffected' });
    state.affected = { status: 'loading' };
    actions.renderAll();
  },
  showTasks(tasks: string[], packages: string[]) {
    state.ui.mode = 'tasks';
    state.ui.taskSelection = [...new Set(tasks)];
    state.ui.taskPackages = [...new Set(packages)];
    state.selected = undefined;
    save();
    actions.renderAll();
    actions.loadTaskGraph(true);
  },
  scheduleTaskLoad() {
    if (state.taskDebounce) clearTimeout(state.taskDebounce);
    state.taskDebounce = window.setTimeout(() => actions.loadTaskGraph(), 350);
  },
  loadTaskGraph(force = false) {
    const key = JSON.stringify([state.ui.taskSelection, state.ui.taskPackages]);
    if (!force && key === state.taskGraphKey && state.taskGraph.status !== 'error') return;
    state.taskGraphKey = key;
    if (!state.ui.taskSelection.length) {
      state.taskGraph = { status: 'idle' };
      if (state.ui.mode === 'tasks') renderGraph();
      return;
    }
    state.taskRequestId++;
    state.taskGraph = { status: 'loading' };
    send({ type: 'loadTaskGraph', requestId: state.taskRequestId, tasks: state.ui.taskSelection, packages: state.ui.taskPackages });
    if (state.ui.mode === 'tasks') {
      renderOverlay(overlayEl, state, canvas.hasNodes(), actions);
      actions.renderSidebar();
    }
  },
  ensureNodeVisible(name: string) {
    if (!canvas.hasNode(name)) actions.toggleHidden(name, false);
  },
  zoomIn: () => canvas.zoomIn(),
  zoomOut: () => canvas.zoomOut(),
  fit: () => canvas.fit(),
  runLayout: (fit = true) => canvas.runLayout(fit),
  exportPng() {
    const dataUrl = canvas.toPngDataUrl();
    if (!dataUrl) return;
    send({ type: 'exportPng', dataUrl, suggestedName: exportPngFilename(state.ui) });
  },
};

const canvas = createGraphCanvas(cyEl, state, {
  onSelect: (id) => actions.select(id),
  onFocus: (id) => actions.setFocus(id),
});

const sidebarView = createSidebarView(sidebarEl, state, actions);

// ------------------------------------------------------------------------------------------------
// Shell listeners & host messages

sidebarToggle.addEventListener('click', () => {
  state.ui.sidebarCollapsed = !state.ui.sidebarCollapsed;
  save();
  app.classList.toggle('collapsed', state.ui.sidebarCollapsed);
  setTimeout(() => canvas.resize(), 0);
});

new MutationObserver(() => {
  state.theme = readTheme();
  canvas.updateStyle();
  renderLegend(legendEl, state, canvas.hasElements());
}).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });

type HostHandlers = { [K in GraphHostMessage['type']]: (msg: Extract<GraphHostMessage, { type: K }>) => void };

const hostHandlers: HostHandlers = {
  workspace(msg) {
    const first = state.graph === undefined;
    state.graph = msg.graph;
    state.affectedBase = msg.affectedBase;
    if (state.graph) pruneUiForWorkspace(state.ui, state.graph);
    actions.renderAll();
    if (state.graph && state.ui.mode === 'tasks' && state.ui.taskSelection.length && (!first || state.taskGraph.status === 'idle')) {
      actions.loadTaskGraph(true);
    }
  },
  setMode: (msg) => actions.setMode(msg.mode),
  focus: (msg) => actions.setFocus(msg.name),
  showTasks: (msg) => actions.showTasks(msg.tasks, msg.packages),
  showAffected: () => actions.showAffected(true),
  taskGraphLoading: () => undefined,
  taskGraph(msg) {
    if (msg.requestId !== state.taskRequestId) return;
    state.taskGraph = { status: 'ok', value: msg.model };
    if (state.selected && !msg.model.tasks.some((t) => t.id === state.selected)) state.selected = undefined;
    if (state.ui.mode === 'tasks') {
      actions.renderSidebar();
      renderGraph();
    }
  },
  taskGraphError(msg) {
    if (msg.requestId !== state.taskRequestId) return;
    state.taskGraph = { status: 'error', message: msg.message };
    if (state.ui.mode === 'tasks') {
      actions.renderSidebar();
      renderGraph();
    }
  },
  affectedLoading() {
    state.affected = { status: 'loading' };
    if (state.ui.mode === 'packages') actions.renderSidebar();
  },
  affected(msg) {
    state.affectedBase = msg.base;
    state.affected = { status: 'ok', value: msg.packages };
    if (state.applyAffectedWhenLoaded) applyAffected();
    else actions.renderAll();
    if (!msg.packages.length) showToast(`No packages affected compared to ${msg.base}`);
  },
  affectedError(msg) {
    state.affectedBase = msg.base;
    state.affected = { status: 'error', message: msg.message };
    state.applyAffectedWhenLoaded = false;
    state.ui.showAffected = false;
    actions.renderAll();
  },
  exported: (msg) => showToast(`Exported ${msg.path.split(/[\\/]/).pop()}`),
};

onMessage<GraphHostMessage>((msg) => {
  (hostHandlers[msg.type] as (m: GraphHostMessage) => void)(msg);
});

actions.renderAll();
ready();

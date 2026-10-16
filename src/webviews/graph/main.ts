import cytoscape from 'cytoscape';
import dagre from 'cytoscape-dagre';
import { executeCommand, h, icon, onMessage, post, ready, vscode } from '../shared/vscode';
import { computeVisibility, VisibilityResult } from '../../features/graph/algorithms';
import { buildPackageElements, buildTaskElements, ElementDef, structureKey } from '../../features/graph/elements';
import type { AffectedPackage, GraphPackage, GraphTask, PackageGraphModel, TaskGraphModel } from '../../features/graph/model';
import type { GraphHostMessage, GraphMode, GraphWebviewMessage } from '../../features/graph/protocol';
import { graphStyle, GraphTheme, measureText, readTheme } from './theme';
import './style.css';

cytoscape.use(dagre);

// ------------------------------------------------------------------------------------------------
// State

interface FocusState {
  name: string;
  depth: number;
  includeDependencies: boolean;
  includeDependents: boolean;
}

interface UiState {
  mode: GraphMode;
  hidden: string[];
  showRoot: boolean;
  groupByFolder: boolean;
  direction: 'TB' | 'LR';
  focus?: FocusState;
  trace?: { from: string; to: string; all: boolean };
  traceFrom: string;
  traceTo: string;
  traceAll: boolean;
  focusDepth: number;
  focusDeps: boolean;
  focusDependents: boolean;
  showAffected: boolean;
  taskSelection: string[];
  taskPackages: string[];
  sidebarCollapsed: boolean;
}

const defaults: UiState = {
  mode: 'packages',
  hidden: [],
  showRoot: false,
  groupByFolder: false,
  direction: 'TB',
  traceFrom: '',
  traceTo: '',
  traceAll: false,
  focusDepth: 0,
  focusDeps: true,
  focusDependents: true,
  showAffected: false,
  taskSelection: [],
  taskPackages: [],
  sidebarCollapsed: false,
};

const ui: UiState = { ...defaults, ...((vscode.getState<{ ui?: Partial<UiState> }>() ?? {}).ui ?? {}) };

type Load<T> = { status: 'idle' } | { status: 'loading' } | { status: 'ok'; value: T } | { status: 'error'; message: string };

let graph: PackageGraphModel | null | undefined; // undefined = not received yet
let affectedBase = 'main';
let affected: Load<AffectedPackage[]> = { status: 'idle' };
let applyAffectedWhenLoaded = false;
let taskGraph: Load<TaskGraphModel> = { status: 'idle' };
let taskGraphKey = '';
let taskRequestId = 0;
let selected: string | undefined;
let pkgSearch = '';
let taskPkgSearch = '';
let taskDebounce: number | undefined;
let toast: string | undefined;

function save() {
  vscode.setState({ ui });
}

const pkgByName = () => new Map((graph?.packages ?? []).map((p) => [p.name, p]));
const affectedNames = (): Set<string> => new Set(affected.status === 'ok' ? affected.value.map((a) => a.name) : []);

// ------------------------------------------------------------------------------------------------
// Layout skeleton

const root = document.getElementById('root')!;
const app = h('div', { class: 'gv-app' });
const sidebar = h('aside', { class: 'gv-sidebar' });
const main = h('main', { class: 'gv-main' });
const cyEl = h('div', { id: 'gv-cy' });
const toolbar = h('div', { class: 'gv-toolbar' });
const banner = h('div', { class: 'gv-banner' });
const legend = h('div', { class: 'gv-legend' });
const overlay = h('div', { class: 'gv-overlay' });
const details = h('div', { class: 'gv-details hidden' });
const sidebarToggle = h('button', { class: 'gv-icon-btn gv-sidebar-toggle', title: 'Toggle sidebar' }, icon('layout-sidebar-left'));
sidebarToggle.addEventListener('click', () => {
  ui.sidebarCollapsed = !ui.sidebarCollapsed;
  save();
  app.classList.toggle('collapsed', ui.sidebarCollapsed);
  setTimeout(() => cy.resize(), 0);
});
main.append(cyEl, sidebarToggle, banner, toolbar, legend, overlay, details);
app.append(sidebar, main);
root.append(app);
app.classList.toggle('collapsed', ui.sidebarCollapsed);

let theme: GraphTheme = readTheme();
const cy = cytoscape({
  container: cyEl,
  style: graphStyle(theme),
  minZoom: 0.08,
  maxZoom: 3,
  boxSelectionEnabled: false,
  autoungrabify: false,
});

const measure = (label: string, bold?: boolean) => measureText(theme, label, bold);

// Re-read theme colors when VS Code switches theme (body class / style changes).
new MutationObserver(() => {
  theme = readTheme();
  cy.style(graphStyle(theme));
  renderLegend();
}).observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });

// ------------------------------------------------------------------------------------------------
// Graph rendering

let currentKey = '';
let lastVis: VisibilityResult | undefined;

function currentElements(): ElementDef[] {
  if (ui.mode === 'packages') {
    if (!graph) return [];
    const vis = computeVisibility(graph.packages, {
      hidden: ui.hidden,
      showRoot: ui.showRoot,
      focus: ui.focus,
      trace: ui.trace,
    });
    lastVis = vis;
    return buildPackageElements(graph, vis, {
      groupByFolder: ui.groupByFolder,
      affected: ui.showAffected ? affectedNames() : undefined,
      focus: ui.focus?.name,
      measure,
    });
  }
  if (taskGraph.status !== 'ok') return [];
  return buildTaskElements(taskGraph.value, { groupByPackage: ui.groupByFolder, measure });
}

function runLayout(fit = true) {
  const layout = cy.layout({
    name: 'dagre',
    rankDir: ui.direction,
    nodeSep: 28,
    rankSep: ui.direction === 'LR' ? 70 : 56,
    edgeSep: 12,
    fit,
    padding: 40,
    animate: false,
  } as any);
  layout.run();
  if (fit && cy.zoom() > 1.4) {
    cy.zoom(1.4);
    cy.center();
  }
}

function renderGraph(forceLayout = false) {
  const els = currentElements();
  const key = structureKey(els, `${ui.mode}|${ui.direction}`);
  if (key !== currentKey || forceLayout) {
    currentKey = key;
    cy.batch(() => {
      cy.elements().remove();
      cy.add(els as cytoscape.ElementDefinition[]);
    });
    if (els.length) runLayout(true);
  } else {
    cy.batch(() => {
      for (const e of els) cy.getElementById(e.data.id).classes(e.classes ?? '');
    });
  }
  if (selected && cy.getElementById(selected).empty()) selected = undefined;
  applySelection();
  renderOverlay();
  renderBanner();
  renderLegend();
  renderDetails();
}

function applySelection() {
  cy.nodes().removeClass('sel');
  if (selected) cy.getElementById(selected).addClass('sel');
}

function select(id: string | undefined, center = false) {
  selected = id;
  applySelection();
  if (id && center) {
    const n = cy.getElementById(id);
    if (n.nonempty()) cy.animate({ center: { eles: n }, duration: 200 });
  }
  renderDetails();
  if (ui.mode === 'packages') renderPackageList();
}

cy.on('mouseover', 'node', (e) => {
  const n = e.target as cytoscape.NodeSingular;
  if (n.hasClass('folder')) return;
  const hood = n.closedNeighborhood();
  // One style pass for the whole graph instead of one per element.
  cy.batch(() => {
    cy.elements().not(hood).not(n.ancestors()).addClass('dim');
    hood.edges().addClass('hl');
    n.addClass('hl-main');
  });
});
cy.on('mouseout', 'node', () => {
  cy.batch(() => cy.elements('.dim, .hl, .hl-main').removeClass('dim hl hl-main'));
});
cy.on('tap', 'node', (e) => {
  const n = e.target as cytoscape.NodeSingular;
  if (n.hasClass('folder')) return;
  select(n.id());
});
cy.on('dbltap', 'node', (e) => {
  const n = e.target as cytoscape.NodeSingular;
  if (ui.mode === 'packages' && !n.hasClass('folder')) setFocus(n.id());
});
cy.on('tap', (e) => {
  if (e.target === cy) select(undefined);
});

// ------------------------------------------------------------------------------------------------
// Toolbar, banner, legend, overlays

function toolButton(iconName: string, title: string, onclick: () => void, active = false) {
  return h('button', { class: `gv-icon-btn${active ? ' active' : ''}`, title, 'aria-label': title, onclick }, icon(iconName));
}

function renderToolbar() {
  toolbar.replaceChildren(
    toolButton('zoom-in', 'Zoom in', () => cy.animate({ zoom: { level: cy.zoom() * 1.25, renderedPosition: center() }, duration: 120 })),
    toolButton('zoom-out', 'Zoom out', () => cy.animate({ zoom: { level: cy.zoom() / 1.25, renderedPosition: center() }, duration: 120 })),
    toolButton('screen-full', 'Fit to screen', () => cy.animate({ fit: { eles: cy.elements(), padding: 40 }, duration: 200 })),
    toolButton('layout', 'Re-run layout', () => runLayout(true)),
    h('span', { class: 'sep' }),
    toolButton('arrow-down', 'Top to bottom', () => setDirection('TB'), ui.direction === 'TB'),
    toolButton('arrow-right', 'Left to right', () => setDirection('LR'), ui.direction === 'LR'),
    toolButton('group-by-ref-type', ui.mode === 'packages' ? 'Group by folder' : 'Group by package', () => {
      ui.groupByFolder = !ui.groupByFolder;
      save();
      renderToolbar();
      renderSidebar();
      renderGraph();
    }, ui.groupByFolder),
    h('span', { class: 'sep' }),
    toolButton('desktop-download', 'Export as PNG', exportPng),
  );
}

function center() {
  return { x: cyEl.clientWidth / 2, y: cyEl.clientHeight / 2 };
}

function setDirection(d: 'TB' | 'LR') {
  if (ui.direction === d) return;
  ui.direction = d;
  save();
  renderToolbar();
  renderSidebar();
  renderGraph(true);
}

function exportPng() {
  if (cy.elements().empty()) return;
  const dataUrl = cy.png({ output: 'base64uri', full: true, scale: 2, bg: theme.bg, maxWidth: 8000, maxHeight: 8000 });
  const name = ui.mode === 'packages' ? 'package-graph.png' : `task-graph-${(ui.taskSelection.join('-') || 'tasks').replace(/[^\w.-]+/g, '_')}.png`;
  send({ type: 'exportPng', dataUrl, suggestedName: name });
}

function chip(content: Array<Node | string>, onClear?: () => void, title = 'Clear') {
  const el = h('div', { class: `gv-chip${onClear ? '' : ' plain'}` }, ...content);
  if (onClear) el.append(toolButton('close', title, onClear));
  return el;
}

function renderBanner() {
  const chips: HTMLElement[] = [];
  if (ui.mode === 'packages' && graph) {
    if (ui.focus) chips.push(chip([icon('target'), `Focused on `, h('b', null, ui.focus.name), ui.focus.depth ? ` (depth ${ui.focus.depth})` : ''], () => setFocus(undefined), 'Clear focus'));
    if (ui.trace) {
      const t = lastVis?.trace;
      const text = !t || !t.paths.length ? ' — no path found' : `${t.paths.length > 1 ? ` — ${t.paths.length} paths` : ''}${t.reversed ? ' (reverse direction)' : ''}`;
      chips.push(chip([icon('git-compare'), h('b', null, ui.trace.from), ' → ', h('b', null, ui.trace.to), text], () => clearTrace(), 'Clear path'));
    }
    if (ui.showAffected && affected.status === 'ok')
      chips.push(chip([icon('git-commit'), `${affected.value.length} affected vs `, h('b', null, affectedBase)], () => clearAffected(), 'Show all packages'));
    const total = graph.packages.filter((p) => ui.showRoot || p.kind !== 'root').length;
    const shown = lastVis?.nodes.size ?? 0;
    if (!ui.focus && !ui.trace && shown < total) chips.push(chip([`${shown} of ${total} packages shown`], () => selectAll(), 'Show all'));
  }
  if (ui.mode === 'tasks' && taskGraph.status === 'ok') {
    const tasks = taskGraph.value.tasks;
    const hits = tasks.filter((t) => t.cacheStatus === 'HIT').length;
    chips.push(chip([icon('git-merge'), h('b', null, ui.taskSelection.join(', ')), ui.taskPackages.length ? ` in ${ui.taskPackages.join(', ')}` : '', ` — ${tasks.length} tasks, ${hits} cached`]));
  }
  if (toast) chips.push(chip([icon('check'), toast]));
  banner.replaceChildren(...chips);
}

function legendItem(color: string, label: string, dashed = false) {
  return h('span', null, h('i', { class: `gv-swatch${dashed ? ' dashed' : ''}`, style: { color } }), label);
}

function renderLegend() {
  if (ui.mode === 'packages') {
    legend.replaceChildren(
      legendItem(theme.app, 'app'),
      legendItem(theme.pkg, 'package'),
      ...(ui.showRoot ? [legendItem(theme.root, 'root //', true)] : []),
      ...(ui.showAffected ? [legendItem(theme.affected, 'affected')] : []),
      h('span', null, icon('arrow-right'), 'depends on'),
    );
  } else {
    legend.replaceChildren(
      legendItem(theme.hit, 'cache HIT'),
      legendItem(theme.miss, 'cache MISS'),
      legendItem(theme.nocache, 'cache disabled'),
      legendItem(theme.fg, 'persistent ∞', true),
      h('span', null, h('i', { style: { opacity: '0.6' } }, 'Aa'), 'no script (skipped)'),
    );
  }
  legend.style.display = cy.elements().nonempty() ? '' : 'none';
}

function overlayContent(iconName: string, title: string, text: string | Node, actions: HTMLElement[] = [], spin = false) {
  return h(
    'div',
    null,
    icon(iconName, `big${spin ? ' tc-spinner' : ''}`),
    h('h3', null, title),
    typeof text === 'string' ? h('p', null, text) : text,
    actions.length ? h('div', { class: 'tc-row', style: { justifyContent: 'center' } }, ...actions) : null,
  );
}

function btn(label: string, onclick: () => void, secondary = false, iconName?: string) {
  return h('button', { class: `tc-btn${secondary ? ' secondary' : ''}`, onclick }, iconName ? icon(iconName) : null, label);
}

function renderOverlay() {
  overlay.className = 'gv-overlay';
  let content: HTMLElement | null = null;
  if (graph === undefined) {
    content = overlayContent('loading', 'Loading workspace…', '', [], true);
  } else if (graph === null) {
    content = overlayContent('warning', 'No Turborepo workspace', 'Open a folder with a root turbo.json to see its package and task graphs.', [
      btn('Refresh', () => executeCommand('turboPilot.refresh'), false, 'refresh'),
    ]);
  } else if (ui.mode === 'packages') {
    if (cy.nodes().empty() && ui.showAffected && affected.status === 'ok' && !affected.value.length)
      content = overlayContent('pass', 'No affected packages', `Nothing changed compared to ${affectedBase}.`, [btn('Show all packages', clearAffected)]);
    else if (cy.nodes().empty())
      content = overlayContent('eye-closed', 'No packages selected', 'Select packages in the sidebar, or show them all.', [btn('Show all packages', selectAll)]);
  } else {
    if (taskGraph.status === 'loading') {
      overlay.className = 'gv-overlay loading';
      content = overlayContent(
        'loading',
        'Calculating task graph…',
        h('p', null, h('code', null, `turbo run ${ui.taskSelection.join(' ')}${ui.taskPackages.map((p) => ` --filter=${p}`).join('')} --dry=json`)),
        [],
        true,
      );
    } else if (taskGraph.status === 'error') {
      content = overlayContent('error', 'Could not compute the task graph', h('pre', null, taskGraph.message), [btn('Retry', () => loadTaskGraph(true), false, 'refresh')]);
    } else if (!ui.taskSelection.length) {
      content = overlayContent('git-merge', 'Choose tasks', 'Pick one or more tasks in the sidebar to see what turbo would run, in which order, and what is already cached.');
    } else if (taskGraph.status === 'ok' && !taskGraph.value.tasks.length) {
      content = overlayContent('circle-slash', 'No tasks to run', 'No package in scope defines the selected task(s).');
    }
  }
  overlay.replaceChildren(...(content ? [content] : []));
  overlay.style.display = content ? '' : 'none';
}

// ------------------------------------------------------------------------------------------------
// Sidebar

function renderSidebar() {
  const modes = h(
    'div',
    { class: 'gv-modes' },
    h('button', { class: ui.mode === 'packages' ? 'active' : '', onclick: () => setMode('packages') }, icon('type-hierarchy'), 'Packages'),
    h('button', { class: ui.mode === 'tasks' ? 'active' : '', onclick: () => setMode('tasks') }, icon('git-merge'), 'Tasks'),
  );
  const body = h('div', { class: 'gv-sidebar-body' });
  if (graph) {
    if (ui.mode === 'packages') body.append(...packageSidebar());
    else body.append(...taskSidebar());
  } else {
    body.append(h('p', { class: 'gv-note', style: { padding: '12px' } }, graph === null ? 'No Turborepo workspace found.' : 'Loading…'));
  }
  sidebar.replaceChildren(modes, body);
}

function section(title: string | Array<Node | string>, ...children: Array<Node | null | false>) {
  return h('div', { class: 'gv-section' }, h('div', { class: 'gv-section-title' }, ...(Array.isArray(title) ? title : [title])), ...children);
}

function checkbox(label: string | Node, checked: boolean, onchange: (v: boolean) => void, title?: string) {
  const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => onchange(input.checked));
  return h('label', { class: 'gv-check', title }, input, label);
}

function searchBox(value: string, placeholder: string, oninput: (v: string) => void) {
  const input = h('input', { type: 'text', placeholder, value }) as HTMLInputElement;
  input.addEventListener('input', () => oninput(input.value));
  return h('div', { class: 'gv-search' }, icon('search'), input);
}

const pkgListEl = h('div', { class: 'gv-list' });
const pkgCountEl = h('span', { class: 'count' });

function packageSidebar(): HTMLElement[] {
  const names = graph!.packages.map((p) => p.name);
  // Packages
  const list = section(
    [icon('package'), 'Packages', h('span', { class: 'spacer' }), pkgCountEl],
    searchBox(pkgSearch, 'Filter packages', (v) => {
      pkgSearch = v;
      renderPackageList();
    }),
    h(
      'div',
      { class: 'gv-linkbar' },
      h('a', { onclick: selectAll }, 'Select all'),
      h('a', { onclick: () => setHidden(names) }, 'Select none'),
      h('a', { onclick: () => showAffected(), title: `Packages changed compared to ${affectedBase} (turbo query affectedPackages)` }, affected.status === 'loading' ? 'Loading affected…' : 'Show affected'),
    ),
    pkgListEl,
  );
  renderPackageList();

  // Affected status
  const affectedSection =
    affected.status === 'error'
      ? h(
          'div',
          { class: 'gv-section' },
          h('div', { class: 'gv-section-title' }, icon('git-commit'), `Affected vs ${affectedBase}`),
          h('p', { class: 'gv-note error' }, affected.message),
          h(
            'div',
            { class: 'gv-buttons' },
            btn('Retry', () => showAffected(true), true, 'refresh'),
            btn('Configure base', () => executeCommand('workbench.action.openSettings', 'turboPilot.affectedBase'), true, 'settings-gear'),
          ),
        )
      : null;

  // Focus
  const byName = pkgByName();
  const focusNames = names.filter((n) => ui.showRoot || byName.get(n)?.kind !== 'root');
  const focusSelect = h('select', null, h('option', { value: '' }, '— none —'), ...focusNames.map((n) => h('option', { value: n, selected: ui.focus?.name === n }, n))) as HTMLSelectElement;
  focusSelect.addEventListener('change', () => setFocus(focusSelect.value || undefined));
  const depthInput = h('input', { type: 'number', min: '0', value: String(ui.focusDepth), title: '0 = unlimited' }) as HTMLInputElement;
  depthInput.addEventListener('change', () => {
    ui.focusDepth = Math.max(0, parseInt(depthInput.value, 10) || 0);
    updateFocusOptions();
  });
  const focus = section(
    [icon('target'), 'Focus'],
    h('div', { class: 'gv-inline' }, h('label', null, 'Package'), focusSelect),
    h('div', { class: 'gv-inline' }, h('label', null, 'Depth'), depthInput),
    checkbox('Include dependencies', ui.focusDeps, (v) => {
      ui.focusDeps = v;
      updateFocusOptions();
    }),
    checkbox('Include dependents', ui.focusDependents, (v) => {
      ui.focusDependents = v;
      updateFocusOptions();
    }),
    h('p', { class: 'gv-note' }, 'Tip: double-click a node to focus it. Depth 0 = all transitive packages.'),
  );

  // Trace
  const opt = (sel: string) => [h('option', { value: '' }, '— select —'), ...focusNames.map((n) => h('option', { value: n, selected: sel === n }, n))];
  const fromSel = h('select', null, ...opt(ui.traceFrom)) as HTMLSelectElement;
  const toSel = h('select', null, ...opt(ui.traceTo)) as HTMLSelectElement;
  fromSel.addEventListener('change', () => {
    ui.traceFrom = fromSel.value;
    save();
  });
  toSel.addEventListener('change', () => {
    ui.traceTo = toSel.value;
    save();
  });
  const traceBtn = btn('Trace', () => {
    if (!ui.traceFrom || !ui.traceTo) return;
    ui.trace = { from: ui.traceFrom, to: ui.traceTo, all: ui.traceAll };
    ui.focus = undefined;
    save();
    renderSidebar();
    renderGraph();
  }, false, 'git-compare');
  const trace = section(
    [icon('git-compare'), 'Trace path'],
    h('div', { class: 'gv-inline' }, h('label', null, 'From'), fromSel),
    h('div', { class: 'gv-inline' }, h('label', null, 'To'), toSel),
    checkbox('Show all paths (not just the shortest)', ui.traceAll, (v) => {
      ui.traceAll = v;
      if (ui.trace) ui.trace = { ...ui.trace, all: v };
      save();
      renderGraph();
    }),
    h('div', { class: 'gv-buttons' }, traceBtn, ui.trace ? btn('Clear', clearTrace, true) : null),
  );

  // Display
  const display = section(
    [icon('settings'), 'Display'],
    checkbox('Group by folder', ui.groupByFolder, (v) => {
      ui.groupByFolder = v;
      save();
      renderToolbar();
      renderGraph();
    }),
    checkbox(
      h('span', null, 'Show workspace root ', h('code', null, '//')),
      ui.showRoot,
      (v) => {
        ui.showRoot = v;
        save();
        renderSidebar();
        renderGraph();
      },
    ),
    h(
      'div',
      { class: 'gv-inline' },
      h('label', null, 'Layout'),
      h(
        'div',
        { class: 'gv-segmented' },
        h('button', { class: ui.direction === 'TB' ? 'active' : '', onclick: () => setDirection('TB') }, icon('arrow-down'), 'Top-down'),
        h('button', { class: ui.direction === 'LR' ? 'active' : '', onclick: () => setDirection('LR') }, icon('arrow-right'), 'Left-right'),
      ),
    ),
  );
  return [list, ...(affectedSection ? [affectedSection] : []), focus, trace, display];
}

function kindColor(p: GraphPackage) {
  return p.kind === 'app' ? theme.app : p.kind === 'root' ? theme.root : theme.pkg;
}

function renderPackageList() {
  if (!graph) return;
  const q = pkgSearch.trim().toLowerCase();
  const hidden = new Set(ui.hidden);
  const aff = affectedNames();
  const packages = graph.packages.filter((p) => (ui.showRoot || p.kind !== 'root') && (!q || p.name.toLowerCase().includes(q) || p.relativePath.toLowerCase().includes(q)));
  const visibleCount = graph.packages.filter((p) => (ui.showRoot || p.kind !== 'root') && !hidden.has(p.name)).length;
  pkgCountEl.textContent = `${visibleCount}/${graph.packages.filter((p) => ui.showRoot || p.kind !== 'root').length}`;
  const groups = new Map<string, GraphPackage[]>();
  for (const p of packages) {
    const key = p.kind === 'root' ? '(root)' : p.folder || '(top level)';
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  const rows: HTMLElement[] = [];
  for (const [folder, pkgs] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    rows.push(h('div', { class: 'gv-list-group' }, icon('folder'), folder));
    for (const p of pkgs) {
      const cb = h('input', { type: 'checkbox', title: 'Show in graph' }) as HTMLInputElement;
      cb.checked = !hidden.has(p.name);
      cb.addEventListener('click', (e) => e.stopPropagation());
      cb.addEventListener('change', () => toggleHidden(p.name, !cb.checked));
      const row = h(
        'div',
        {
          class: `gv-item${selected === p.name ? ' selected' : ''}`,
          title: `${p.name}\n${p.relativePath}`,
          onclick: () => {
            if (cy.getElementById(p.name).empty()) {
              toggleHidden(p.name, false);
            }
            select(p.name, true);
          },
        },
        cb,
        h('span', { class: 'kind', style: { background: kindColor(p) } }),
        h('span', { class: 'name' }, p.name),
        aff.has(p.name) && ui.showAffected ? h('span', { class: 'tag', title: affectedReason(p.name) }, 'affected') : null,
        h(
          'span',
          { class: 'actions' },
          toolButton('target', 'Focus', () => setFocus(p.name)),
          toolButton('info', 'Package details', () => executeCommand('turboPilot.showPackageDetails', p.name)),
        ),
      );
      row.querySelectorAll('.actions button').forEach((b) => b.addEventListener('click', (e) => e.stopPropagation()));
      rows.push(row);
    }
  }
  if (!rows.length) rows.push(h('p', { class: 'gv-note', style: { padding: '0 12px' } }, 'No packages match the filter.'));
  pkgListEl.replaceChildren(...rows);
}

function affectedReason(name: string) {
  return affected.status === 'ok' ? affected.value.find((a) => a.name === name)?.reason ?? '' : '';
}

const taskPkgListEl = h('div', { class: 'gv-list' });

function taskSidebar(): HTMLElement[] {
  const g = graph!;
  const turboTasks = g.turboTaskNames;
  const tasksSection = section(
    [icon('checklist'), 'Tasks', h('span', { class: 'spacer' }), h('span', { class: 'count' }, `${ui.taskSelection.length} selected`)],
    turboTasks.length
      ? h(
          'div',
          null,
          ...turboTasks.map((t) =>
            checkbox(t, ui.taskSelection.includes(t), (v) => {
              ui.taskSelection = v ? [...ui.taskSelection, t] : ui.taskSelection.filter((x) => x !== t);
              save();
              scheduleTaskLoad();
              renderSidebar();
            }),
          ),
        )
      : h('p', { class: 'gv-note' }, 'turbo.json defines no tasks.'),
  );
  const packagesSection = section(
    [icon('package'), 'Packages', h('span', { class: 'spacer' }), h('span', { class: 'count' }, ui.taskPackages.length ? `${ui.taskPackages.length} selected` : 'all')],
    searchBox(taskPkgSearch, 'Filter packages', (v) => {
      taskPkgSearch = v;
      renderTaskPackageList();
    }),
    h(
      'div',
      { class: 'gv-linkbar' },
      h(
        'a',
        {
          class: ui.taskPackages.length ? '' : 'disabled',
          onclick: () => {
            ui.taskPackages = [];
            save();
            scheduleTaskLoad();
            renderSidebar();
          },
        },
        'All packages',
      ),
    ),
    taskPkgListEl,
    h('p', { class: 'gv-note' }, 'Nothing selected = all packages. Dependency tasks of selected packages are always included.'),
  );
  renderTaskPackageList();
  const actions = h(
    'div',
    { class: 'gv-section' },
    h(
      'div',
      { class: 'gv-buttons', style: { marginTop: '0' } },
      btn('Refresh', () => loadTaskGraph(true), false, 'refresh'),
      btn('Pick…', () => send({ type: 'showTaskGraphPicker' }), true, 'list-selection'),
    ),
    taskGraph.status === 'ok' ? taskSummary(taskGraph.value) : null,
  );
  const display = section(
    [icon('settings'), 'Display'],
    checkbox('Group by package', ui.groupByFolder, (v) => {
      ui.groupByFolder = v;
      save();
      renderToolbar();
      renderGraph();
    }),
    h(
      'div',
      { class: 'gv-inline' },
      h('label', null, 'Layout'),
      h(
        'div',
        { class: 'gv-segmented' },
        h('button', { class: ui.direction === 'TB' ? 'active' : '', onclick: () => setDirection('TB') }, icon('arrow-down'), 'Top-down'),
        h('button', { class: ui.direction === 'LR' ? 'active' : '', onclick: () => setDirection('LR') }, icon('arrow-right'), 'Left-right'),
      ),
    ),
  );
  return [tasksSection, packagesSection, actions, display];
}

function taskSummary(m: TaskGraphModel) {
  const hit = m.tasks.filter((t) => t.cacheStatus === 'HIT' && !t.cacheDisabled).length;
  const disabled = m.tasks.filter((t) => t.cacheDisabled).length;
  const noScript = m.tasks.filter((t) => !t.command).length;
  return h(
    'div',
    { class: 'gv-badges', style: { marginTop: '10px' } },
    h('span', { class: 'tc-badge' }, `${m.tasks.length} tasks`),
    h('span', { class: 'tc-badge success' }, `${hit} HIT`),
    h('span', { class: 'tc-badge warning' }, `${m.tasks.length - hit - disabled} MISS`),
    disabled ? h('span', { class: 'tc-badge' }, `${disabled} uncached`) : null,
    noScript ? h('span', { class: 'tc-badge', title: 'Tasks in the graph without a script in package.json; turbo skips them.' }, `${noScript} no script`) : null,
  );
}

function renderTaskPackageList() {
  if (!graph) return;
  const q = taskPkgSearch.trim().toLowerCase();
  const sel = new Set(ui.taskPackages);
  const rows = graph.packages
    .filter((p) => !q || p.name.toLowerCase().includes(q) || p.relativePath.toLowerCase().includes(q))
    .map((p) => {
      const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
      cb.checked = sel.has(p.name);
      cb.addEventListener('change', () => {
        ui.taskPackages = cb.checked ? [...ui.taskPackages, p.name] : ui.taskPackages.filter((x) => x !== p.name);
        save();
        scheduleTaskLoad();
        renderSidebar();
      });
      return h('label', { class: 'gv-item', title: p.relativePath || '(root)' }, cb, h('span', { class: 'kind', style: { background: kindColor(p) } }), h('span', { class: 'name' }, p.name));
    });
  taskPkgListEl.replaceChildren(...(rows.length ? rows : [h('p', { class: 'gv-note', style: { padding: '0 12px' } }, 'No packages match the filter.')]));
}

// ------------------------------------------------------------------------------------------------
// Details card

function renderDetails() {
  if (!selected || !graph) {
    details.className = 'gv-details hidden';
    details.replaceChildren();
    return;
  }
  if (ui.mode === 'packages') {
    const p = pkgByName().get(selected);
    if (!p) return void (details.className = 'gv-details hidden');
    details.className = 'gv-details';
    details.replaceChildren(...packageDetails(p));
  } else {
    const t = taskGraph.status === 'ok' ? taskGraph.value.tasks.find((x) => x.id === selected) : undefined;
    if (!t) return void (details.className = 'gv-details hidden');
    details.className = 'gv-details';
    details.replaceChildren(...taskDetails(t));
  }
}

function detailsHead(title: string, sub: Node | null, badges: Array<HTMLElement | null>) {
  return h(
    'div',
    { class: 'gv-details-head' },
    h('div', { class: 'title' }, h('h2', null, title), sub, h('div', { class: 'gv-badges' }, ...badges)),
    toolButton('close', 'Close', () => select(undefined)),
  );
}

function nameChips(names: string[], onclick: (n: string) => void, empty: string) {
  if (!names.length) return h('div', { class: 'gv-empty-inline' }, empty);
  return h('div', { class: 'gv-chips' }, ...names.map((n) => h('span', { class: 'gv-tag link', title: n, onclick: () => onclick(n) }, n)));
}

function packageDetails(p: GraphPackage): HTMLElement[] {
  const aff = ui.showAffected && affectedNames().has(p.name);
  const goTo = (n: string) => {
    if (cy.getElementById(n).empty()) toggleHidden(n, false);
    select(n, true);
  };
  const tasks = p.tasks.length
    ? h(
        'div',
        null,
        ...p.tasks.map((t) =>
          h(
            'div',
            { class: 'gv-task-row' },
            icon(t.inTurboJson ? 'symbol-event' : 'terminal', 'tc-muted'),
            h('span', { class: 'name', title: t.command ?? '' }, t.name),
            t.command ? h('span', { class: 'cmd', title: t.command }, t.command) : h('span', { class: 'cmd' }, 'turbo.json only'),
            t.inTurboJson
              ? toolButton('git-merge', 'Show task graph', () => showTasks([t.name], [p.name]))
              : null,
            toolButton('play', `Run ${p.name}#${t.name}`, () => send({ type: 'runTask', package: p.name, task: t.name })),
          ),
        ),
      )
    : h('div', { class: 'gv-empty-inline' }, 'No scripts or tasks.');
  return [
    detailsHead(p.name, h('div', { class: 'tc-muted' }, p.relativePath || '(workspace root)'), [
      h('span', { class: 'tc-badge' }, p.kind),
      p.version ? h('span', { class: 'tc-badge' }, `v${p.version}`) : null,
      aff ? h('span', { class: 'tc-badge warning', title: affectedReason(p.name) }, 'affected') : null,
    ]),
    h(
      'div',
      { class: 'gv-details-body' },
      h(
        'div',
        { class: 'gv-buttons', style: { marginTop: '0' } },
        btn('Details', () => executeCommand('turboPilot.showPackageDetails', p.name), false, 'info'),
        btn('package.json', () => post({ type: 'openFile', path: p.packageJsonPath }), true, 'go-to-file'),
        p.kind !== 'root' ? btn(ui.focus?.name === p.name ? 'Unfocus' : 'Focus', () => setFocus(ui.focus?.name === p.name ? undefined : p.name), true, 'target') : null,
      ),
      aff ? h('p', { class: 'gv-note' }, icon('git-commit'), ' ', affectedReason(p.name)) : null,
      h('h4', null, `Depends on (${p.dependencies.length})`),
      nameChips(p.dependencies, goTo, 'No internal dependencies.'),
      h('h4', null, `Used by (${p.dependents.length})`),
      nameChips(p.dependents, goTo, 'No internal dependents.'),
      h('h4', null, `Tasks (${p.tasks.length})`),
      tasks,
    ),
  ];
}

function list(items: string[], render?: (s: string) => Node) {
  if (!items.length) return h('div', { class: 'gv-empty-inline' }, 'None');
  return h('div', { class: 'gv-files' }, ...items.map((s) => h('div', { title: s }, render ? render(s) : s)));
}

function taskDetails(t: GraphTask): HTMLElement[] {
  const m = taskGraph.status === 'ok' ? taskGraph.value : undefined;
  const pkg = pkgByName().get(t.package);
  const statusBadge = t.cacheDisabled
    ? h('span', { class: 'tc-badge' }, 'cache disabled')
    : t.cacheStatus === 'HIT'
      ? h('span', { class: 'tc-badge success' }, `HIT${t.cacheLocal ? ' · local' : ''}${t.cacheRemote ? ' · remote' : ''}`)
      : h('span', { class: 'tc-badge warning' }, 'MISS');
  const inputs = Object.keys(t.inputs).sort();
  const env = t.env;
  const envRows: Array<[string, string[]]> = [
    ['env', env.specified],
    ['configured', env.configured],
    ['inferred', env.inferred],
    ['passThroughEnv', env.passThrough],
  ];
  const goTo = (id: string) => select(id, true);
  return [
    detailsHead(t.task, h('div', { class: 'tc-muted' }, t.package), [
      statusBadge,
      t.persistent ? h('span', { class: 'tc-badge' }, 'persistent') : null,
      t.interactive ? h('span', { class: 'tc-badge' }, 'interactive') : null,
      !t.command ? h('span', { class: 'tc-badge', title: 'The package has no such script; turbo skips it.' }, 'no script') : null,
    ]),
    h(
      'div',
      { class: 'gv-details-body' },
      h(
        'div',
        { class: 'gv-buttons', style: { marginTop: '0' } },
        t.command ? btn('Run this task', () => send({ type: 'runTask', package: t.package, task: t.task }), false, 'play') : null,
        t.logFile ? btn('Log', () => send({ type: 'openLog', path: t.logFile! }), true, 'output') : null,
        pkg ? btn('Package', () => executeCommand('turboPilot.showPackageDetails', t.package), true, 'info') : null,
      ),
      h('h4', null, 'Command'),
      t.command ? h('pre', null, t.command) : h('div', { class: 'gv-empty-inline' }, 'No script in package.json — turbo skips this task.'),
      h(
        'dl',
        { class: 'gv-kv', style: { marginTop: '10px' } },
        h('dt', null, 'Hash'),
        h('dd', { class: 'gv-hash' }, t.hash),
        ...(t.cacheStatus === 'HIT' && t.timeSaved ? [h('dt', null, 'Time saved'), h('dd', null, `${(t.timeSaved / 1000).toFixed(1)}s`)] : []),
        ...(t.framework ? [h('dt', null, 'Framework'), h('dd', null, t.framework)] : []),
        ...(t.envMode ? [h('dt', null, 'Env mode'), h('dd', null, t.envMode)] : []),
        ...(m?.turboVersion ? [h('dt', null, 'turbo'), h('dd', null, m.turboVersion)] : []),
      ),
      h('h4', null, 'dependsOn'),
      t.dependsOn.length ? h('div', { class: 'gv-chips' }, ...t.dependsOn.map((d) => h('span', { class: 'gv-tag mono' }, d))) : h('div', { class: 'gv-empty-inline' }, 'None'),
      h('h4', null, `Runs after (${t.dependencies.length})`),
      nameChips(t.dependencies, goTo, 'No task dependencies.'),
      h('h4', null, `Required by (${t.dependents.length})`),
      nameChips(t.dependents, goTo, 'Nothing depends on this task.'),
      ...(t.with.length ? [h('h4', null, 'Runs with'), nameChips(t.with, () => undefined, '')] : []),
      h('h4', null, `Inputs (${inputs.length} files)`),
      list(inputs, (f) => h('a', { title: `${f}\n${t.inputs[f]}`, onclick: () => send({ type: 'openInput', directory: t.directory, file: f }) }, f)),
      h('h4', null, 'Outputs'),
      t.outputs.length ? h('div', { class: 'gv-chips' }, ...t.outputs.map((o) => h('span', { class: 'gv-tag mono' }, o))) : h('div', { class: 'gv-empty-inline' }, 'None'),
      ...(t.expandedOutputs.length ? [h('h4', null, `Cached output files (${t.expandedOutputs.length})`), list(t.expandedOutputs)] : []),
      h('h4', null, 'Environment variables'),
      envRows.some(([, v]) => v.length)
        ? h('dl', { class: 'gv-kv' }, ...envRows.filter(([, v]) => v.length).flatMap(([k, v]) => [h('dt', null, k), h('dd', { class: 'mono' }, v.join(', '))]))
        : h('div', { class: 'gv-empty-inline' }, 'None'),
      ...(t.logFile ? [h('h4', null, 'Log file'), h('a', { class: 'mono', style: { wordBreak: 'break-all' }, onclick: () => send({ type: 'openLog', path: t.logFile! }) }, t.logFile)] : []),
    ),
  ];
}

// ------------------------------------------------------------------------------------------------
// Actions

function send(msg: GraphWebviewMessage) {
  post(msg);
}

function setMode(mode: GraphMode) {
  if (ui.mode === mode) return;
  ui.mode = mode;
  selected = undefined;
  save();
  renderAll();
  if (mode === 'tasks' && taskGraph.status === 'idle' && ui.taskSelection.length) loadTaskGraph();
}

function setHidden(hidden: string[]) {
  ui.hidden = hidden;
  ui.focus = undefined;
  ui.trace = undefined;
  save();
  renderPackageList();
  renderGraph();
}

function toggleHidden(name: string, hide: boolean) {
  const set = new Set(ui.hidden);
  if (hide) set.add(name);
  else set.delete(name);
  setHidden([...set]);
}

function selectAll() {
  ui.showAffected = false;
  setHidden([]);
  renderSidebar();
}

function setFocus(name: string | undefined) {
  ui.mode = 'packages';
  ui.trace = undefined;
  ui.focus = name ? { name, depth: ui.focusDepth, includeDependencies: ui.focusDeps, includeDependents: ui.focusDependents } : undefined;
  if (name) selected = name;
  save();
  renderAll();
  if (name) setTimeout(() => select(name, true), 0);
}

function updateFocusOptions() {
  if (ui.focus) ui.focus = { ...ui.focus, depth: ui.focusDepth, includeDependencies: ui.focusDeps, includeDependents: ui.focusDependents };
  save();
  renderGraph();
  renderBanner();
}

function clearTrace() {
  ui.trace = undefined;
  save();
  renderSidebar();
  renderGraph();
}

function clearAffected() {
  ui.showAffected = false;
  setHidden([]);
  renderSidebar();
}

function showAffected(force = false) {
  ui.mode = 'packages';
  applyAffectedWhenLoaded = true;
  if (affected.status === 'ok' && !force) {
    applyAffected();
    return;
  }
  send({ type: 'loadAffected' });
  affected = { status: 'loading' };
  renderAll();
}

function applyAffected() {
  applyAffectedWhenLoaded = false;
  if (affected.status !== 'ok' || !graph) return;
  const names = new Set(affected.value.map((a) => a.name));
  ui.showAffected = true;
  ui.focus = undefined;
  ui.trace = undefined;
  ui.hidden = graph.packages.map((p) => p.name).filter((n) => !names.has(n));
  if (names.has('//')) ui.showRoot = true;
  save();
  renderAll();
}

function showTasks(tasks: string[], packages: string[]) {
  ui.mode = 'tasks';
  ui.taskSelection = [...new Set(tasks)];
  ui.taskPackages = [...new Set(packages)];
  selected = undefined;
  save();
  renderAll();
  loadTaskGraph(true);
}

function scheduleTaskLoad() {
  if (taskDebounce) clearTimeout(taskDebounce);
  taskDebounce = window.setTimeout(() => loadTaskGraph(), 350);
}

function loadTaskGraph(force = false) {
  const key = JSON.stringify([ui.taskSelection, ui.taskPackages]);
  if (!force && key === taskGraphKey && taskGraph.status !== 'error') return;
  taskGraphKey = key;
  if (!ui.taskSelection.length) {
    taskGraph = { status: 'idle' };
    if (ui.mode === 'tasks') renderGraph();
    return;
  }
  taskRequestId++;
  taskGraph = { status: 'loading' };
  send({ type: 'loadTaskGraph', requestId: taskRequestId, tasks: ui.taskSelection, packages: ui.taskPackages });
  if (ui.mode === 'tasks') {
    renderOverlay();
    renderSidebar();
  }
}

function showToast(text: string) {
  toast = text;
  renderBanner();
  setTimeout(() => {
    toast = undefined;
    renderBanner();
  }, 3500);
}

function renderAll() {
  renderSidebar();
  renderToolbar();
  renderGraph();
}

// ------------------------------------------------------------------------------------------------
// Host messages

onMessage<GraphHostMessage>((msg) => {
  switch (msg.type) {
    case 'workspace': {
      const first = graph === undefined;
      graph = msg.graph;
      affectedBase = msg.affectedBase;
      if (graph) {
        const names = new Set(graph.packages.map((p) => p.name));
        ui.hidden = ui.hidden.filter((n) => names.has(n));
        if (ui.focus && !names.has(ui.focus.name)) ui.focus = undefined;
        if (ui.trace && (!names.has(ui.trace.from) || !names.has(ui.trace.to))) ui.trace = undefined;
        const tasks = new Set(graph.turboTaskNames);
        ui.taskSelection = ui.taskSelection.filter((t) => tasks.has(t));
        ui.taskPackages = ui.taskPackages.filter((p) => names.has(p));
      }
      renderAll();
      // Keep the task graph in sync with workspace changes.
      if (graph && ui.mode === 'tasks' && ui.taskSelection.length && (!first || taskGraph.status === 'idle')) loadTaskGraph(true);
      return;
    }
    case 'setMode':
      setMode(msg.mode);
      return;
    case 'focus':
      setFocus(msg.name);
      return;
    case 'showTasks':
      showTasks(msg.tasks, msg.packages);
      return;
    case 'showAffected':
      showAffected(true);
      return;
    case 'taskGraphLoading':
      return;
    case 'taskGraph':
      if (msg.requestId !== taskRequestId) return;
      taskGraph = { status: 'ok', value: msg.model };
      if (selected && !msg.model.tasks.some((t) => t.id === selected)) selected = undefined;
      if (ui.mode === 'tasks') {
        renderSidebar();
        renderGraph();
      }
      return;
    case 'taskGraphError':
      if (msg.requestId !== taskRequestId) return;
      taskGraph = { status: 'error', message: msg.message };
      if (ui.mode === 'tasks') {
        renderSidebar();
        renderGraph();
      }
      return;
    case 'affectedLoading':
      affected = { status: 'loading' };
      if (ui.mode === 'packages') renderSidebar();
      return;
    case 'affected':
      affectedBase = msg.base;
      affected = { status: 'ok', value: msg.packages };
      if (applyAffectedWhenLoaded) applyAffected();
      else renderAll();
      if (!msg.packages.length) showToast(`No packages affected compared to ${msg.base}`);
      return;
    case 'affectedError':
      affectedBase = msg.base;
      affected = { status: 'error', message: msg.message };
      applyAffectedWhenLoaded = false;
      ui.showAffected = false;
      renderAll();
      return;
    case 'exported':
      showToast(`Exported ${msg.path.split(/[\\/]/).pop()}`);
      return;
  }
});

new ResizeObserver(() => cy.resize()).observe(cyEl);

renderAll();
ready();

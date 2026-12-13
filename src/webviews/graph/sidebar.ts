// Sidebar shell (mode switcher) and Package Graph sidebar controls.
import type { GraphPackage } from '../../features/graph/model';
import { executeCommand, h, icon } from '../shared/vscode';
import { affectedNames, affectedReason, type GraphActions, type GraphState, kindColor, pkgByName } from './state';
import { createTaskSidebarView } from './taskSidebar';
import { btn, checkbox, layoutDirectionControl, searchBox, section, toolButton } from './ui';

export interface SidebarView {
  renderSidebar(): void;
  renderPackageList(): void;
}

function groupPackagesByFolder(packages: GraphPackage[]): Array<[string, GraphPackage[]]> {
  const groups = new Map<string, GraphPackage[]>();
  for (const p of packages) {
    const key = p.kind === 'root' ? '(root)' : p.folder || '(top level)';
    const list = groups.get(key);
    if (list) list.push(p);
    else groups.set(key, [p]);
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function packageRow(p: GraphPackage, state: GraphState, hidden: Set<string>, aff: Set<string>, actions: GraphActions): HTMLElement {
  const cb = h('input', { type: 'checkbox', title: 'Show in graph' }) as HTMLInputElement;
  cb.checked = !hidden.has(p.name);
  cb.addEventListener('click', (e) => e.stopPropagation());
  cb.addEventListener('change', () => actions.toggleHidden(p.name, !cb.checked));

  const row = h(
    'div',
    {
      class: `gv-item${state.selected === p.name ? ' selected' : ''}`,
      title: `${p.name}\n${p.relativePath}`,
      onclick: () => {
        actions.ensureNodeVisible(p.name);
        actions.select(p.name, true);
      },
    },
    cb,
    h('span', { class: 'kind', style: { background: kindColor(state.theme, p) } }),
    h('span', { class: 'name' }, p.name),
    aff.has(p.name) && state.ui.showAffected ? h('span', { class: 'tag', title: affectedReason(state, p.name) }, 'affected') : null,
    h(
      'span',
      { class: 'actions' },
      toolButton('target', 'Focus', () => actions.setFocus(p.name)),
      toolButton('info', 'Package details', () => executeCommand('turboPilot.showPackageDetails', p.name)),
    ),
  );
  row.querySelectorAll('.actions button').forEach((b) => b.addEventListener('click', (e) => e.stopPropagation()));
  return row;
}

function affectedErrorSection(state: GraphState, actions: GraphActions): HTMLElement | null {
  if (state.affected.status !== 'error') return null;
  return h(
    'div',
    { class: 'gv-section' },
    h('div', { class: 'gv-section-title' }, icon('git-commit'), `Affected vs ${state.affectedBase}`),
    h('p', { class: 'gv-note error' }, state.affected.message),
    h(
      'div',
      { class: 'gv-buttons' },
      btn('Retry', () => actions.showAffected(true), true, 'refresh'),
      btn('Configure base', () => executeCommand('workbench.action.openSettings', 'turboPilot.affectedBase'), true, 'settings-gear'),
    ),
  );
}

function focusSection(state: GraphState, focusNames: string[], actions: GraphActions): HTMLElement {
  const { ui } = state;
  const focusSelect = h(
    'select',
    null,
    h('option', { value: '' }, '— none —'),
    ...focusNames.map((n) => h('option', { value: n, selected: ui.focus?.name === n }, n)),
  ) as HTMLSelectElement;
  focusSelect.addEventListener('change', () => actions.setFocus(focusSelect.value || undefined));

  const depthInput = h('input', { type: 'number', min: '0', value: String(ui.focusDepth), title: '0 = unlimited' }) as HTMLInputElement;
  depthInput.addEventListener('change', () => {
    ui.focusDepth = Math.max(0, parseInt(depthInput.value, 10) || 0);
    actions.updateFocusOptions();
  });

  return section(
    [icon('target'), 'Focus'],
    h('div', { class: 'gv-inline' }, h('label', null, 'Package'), focusSelect),
    h('div', { class: 'gv-inline' }, h('label', null, 'Depth'), depthInput),
    checkbox('Include dependencies', ui.focusDeps, (v) => {
      ui.focusDeps = v;
      actions.updateFocusOptions();
    }),
    checkbox('Include dependents', ui.focusDependents, (v) => {
      ui.focusDependents = v;
      actions.updateFocusOptions();
    }),
    h('p', { class: 'gv-note' }, 'Tip: double-click a node to focus it. Depth 0 = all transitive packages.'),
  );
}

function traceSection(state: GraphState, focusNames: string[], actions: GraphActions): HTMLElement {
  const { ui } = state;
  const options = (sel: string) => [h('option', { value: '' }, '— select —'), ...focusNames.map((n) => h('option', { value: n, selected: sel === n }, n))];
  const fromSel = h('select', null, ...options(ui.traceFrom)) as HTMLSelectElement;
  const toSel = h('select', null, ...options(ui.traceTo)) as HTMLSelectElement;
  fromSel.addEventListener('change', () => {
    ui.traceFrom = fromSel.value;
    actions.save();
  });
  toSel.addEventListener('change', () => {
    ui.traceTo = toSel.value;
    actions.save();
  });

  const traceBtn = btn(
    'Trace',
    () => {
      if (!ui.traceFrom || !ui.traceTo) return;
      ui.trace = { from: ui.traceFrom, to: ui.traceTo, all: ui.traceAll };
      ui.focus = undefined;
      actions.save();
      actions.renderSidebar();
      actions.renderGraph();
    },
    false,
    'git-compare',
  );

  return section(
    [icon('git-compare'), 'Trace path'],
    h('div', { class: 'gv-inline' }, h('label', null, 'From'), fromSel),
    h('div', { class: 'gv-inline' }, h('label', null, 'To'), toSel),
    checkbox('Show all paths (not just the shortest)', ui.traceAll, (v) => {
      ui.traceAll = v;
      if (ui.trace) ui.trace = { ...ui.trace, all: v };
      actions.save();
      actions.renderGraph();
    }),
    h('div', { class: 'gv-buttons' }, traceBtn, ui.trace ? btn('Clear', actions.clearTrace, true) : null),
  );
}

export function createSidebarView(sidebarEl: HTMLElement, state: GraphState, actions: GraphActions): SidebarView {
  const pkgListEl = h('div', { class: 'gv-list' });
  const pkgCountEl = h('span', { class: 'count' });
  const renderTaskSidebar = createTaskSidebarView(state, actions);

  function renderPackageList() {
    if (!state.graph) return;
    const { ui } = state;
    const q = state.pkgSearch.trim().toLowerCase();
    const hidden = new Set(ui.hidden);
    const aff = affectedNames(state);
    const allEligible = state.graph.packages.filter((p) => ui.showRoot || p.kind !== 'root');
    const visibleCount = allEligible.filter((p) => !hidden.has(p.name)).length;
    pkgCountEl.textContent = `${visibleCount}/${allEligible.length}`;

    const filtered = allEligible.filter((p) => !q || p.name.toLowerCase().includes(q) || p.relativePath.toLowerCase().includes(q));
    const rows: HTMLElement[] = [];
    for (const [folder, pkgs] of groupPackagesByFolder(filtered)) {
      rows.push(h('div', { class: 'gv-list-group' }, icon('folder'), folder));
      for (const p of pkgs) rows.push(packageRow(p, state, hidden, aff, actions));
    }
    if (!rows.length) rows.push(h('p', { class: 'gv-note', style: { padding: '0 12px' } }, 'No packages match the filter.'));
    pkgListEl.replaceChildren(...rows);
  }

  function packageSidebar(): HTMLElement[] {
    const graph = state.graph;
    if (!graph) return [];
    const { ui } = state;
    const names = graph.packages.map((p) => p.name);
    const list = section(
      [icon('package'), 'Packages', h('span', { class: 'spacer' }), pkgCountEl],
      searchBox(state.pkgSearch, 'Filter packages', (v) => {
        state.pkgSearch = v;
        renderPackageList();
      }),
      h(
        'div',
        { class: 'gv-linkbar' },
        h('a', { onclick: actions.selectAll }, 'Select all'),
        h('a', { onclick: () => actions.setHidden(names) }, 'Select none'),
        h('a', { onclick: () => actions.showAffected(), title: `Packages changed compared to ${state.affectedBase} (turbo query affectedPackages)` }, state.affected.status === 'loading' ? 'Loading affected…' : 'Show affected'),
      ),
      pkgListEl,
    );
    renderPackageList();

    const byName = pkgByName(state);
    const focusNames = names.filter((n) => ui.showRoot || byName.get(n)?.kind !== 'root');
    const affErr = affectedErrorSection(state, actions);
    const display = section(
      [icon('settings'), 'Display'],
      checkbox('Group by folder', ui.groupByFolder, (v) => {
        ui.groupByFolder = v;
        actions.save();
        actions.renderToolbar();
        actions.renderGraph();
      }),
      checkbox(h('span', null, 'Show workspace root ', h('code', null, '//')), ui.showRoot, (v) => {
        ui.showRoot = v;
        actions.save();
        renderSidebar();
        actions.renderGraph();
      }),
      layoutDirectionControl(ui.direction, actions.setDirection),
    );
    return [list, ...(affErr ? [affErr] : []), focusSection(state, focusNames, actions), traceSection(state, focusNames, actions), display];
  }

  function renderSidebar() {
    const modes = h(
      'div',
      { class: 'gv-modes' },
      h('button', { class: state.ui.mode === 'packages' ? 'active' : '', onclick: () => actions.setMode('packages') }, icon('type-hierarchy'), 'Packages'),
      h('button', { class: state.ui.mode === 'tasks' ? 'active' : '', onclick: () => actions.setMode('tasks') }, icon('git-merge'), 'Tasks'),
    );
    const body = h('div', { class: 'gv-sidebar-body' });
    if (state.graph) {
      body.append(...(state.ui.mode === 'packages' ? packageSidebar() : renderTaskSidebar()));
    } else {
      body.append(h('p', { class: 'gv-note', style: { padding: '12px' } }, state.graph === null ? 'No Turborepo workspace found.' : 'Loading…'));
    }
    sidebarEl.replaceChildren(modes, body);
  }

  return { renderSidebar, renderPackageList };
}

// Sidebar controls for Task Graph mode.
import type { TaskGraphModel } from '../../features/graph/model';
import { h, icon } from '../shared/vscode';
import { type GraphActions, type GraphState, kindColor } from './state';
import { btn, checkbox, layoutDirectionControl, searchBox, section } from './ui';

function taskSummary(m: TaskGraphModel): HTMLElement {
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

export function createTaskSidebarView(state: GraphState, actions: GraphActions): () => HTMLElement[] {
  const taskPkgListEl = h('div', { class: 'gv-list' });

  function renderTaskPackageList() {
    if (!state.graph) return;
    const q = state.taskPkgSearch.trim().toLowerCase();
    const sel = new Set(state.ui.taskPackages);
    const rows = state.graph.packages
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.relativePath.toLowerCase().includes(q))
      .map((p) => {
        const cb = h('input', { type: 'checkbox' }) as HTMLInputElement;
        cb.checked = sel.has(p.name);
        cb.addEventListener('change', () => {
          state.ui.taskPackages = cb.checked ? [...state.ui.taskPackages, p.name] : state.ui.taskPackages.filter((x) => x !== p.name);
          actions.save();
          actions.scheduleTaskLoad();
          actions.renderSidebar();
        });
        return h('label', { class: 'gv-item', title: p.relativePath || '(root)' }, cb, h('span', { class: 'kind', style: { background: kindColor(state.theme, p) } }), h('span', { class: 'name' }, p.name));
      });
    taskPkgListEl.replaceChildren(...(rows.length ? rows : [h('p', { class: 'gv-note', style: { padding: '0 12px' } }, 'No packages match the filter.')]));
  }

  return function renderTaskSidebar(): HTMLElement[] {
    const graph = state.graph;
    if (!graph) return [];
    const { ui } = state;

    const tasksSection = section(
      [icon('checklist'), 'Tasks', h('span', { class: 'spacer' }), h('span', { class: 'count' }, `${ui.taskSelection.length} selected`)],
      graph.turboTaskNames.length
        ? h(
            'div',
            null,
            ...graph.turboTaskNames.map((t) =>
              checkbox(t, ui.taskSelection.includes(t), (v) => {
                ui.taskSelection = v ? [...ui.taskSelection, t] : ui.taskSelection.filter((x) => x !== t);
                actions.save();
                actions.scheduleTaskLoad();
                actions.renderSidebar();
              }),
            ),
          )
        : h('p', { class: 'gv-note' }, 'turbo.json defines no tasks.'),
    );

    const packagesSection = section(
      [icon('package'), 'Packages', h('span', { class: 'spacer' }), h('span', { class: 'count' }, ui.taskPackages.length ? `${ui.taskPackages.length} selected` : 'all')],
      searchBox(state.taskPkgSearch, 'Filter packages', (v) => {
        state.taskPkgSearch = v;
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
              actions.save();
              actions.scheduleTaskLoad();
              actions.renderSidebar();
            },
          },
          'All packages',
        ),
      ),
      taskPkgListEl,
      h('p', { class: 'gv-note' }, 'Nothing selected = all packages. Dependency tasks of selected packages are always included.'),
    );
    renderTaskPackageList();

    const taskActions = h(
      'div',
      { class: 'gv-section' },
      h(
        'div',
        { class: 'gv-buttons', style: { marginTop: '0' } },
        btn('Refresh', () => actions.loadTaskGraph(true), false, 'refresh'),
        btn('Pick…', () => actions.send({ type: 'showTaskGraphPicker' }), true, 'list-selection'),
      ),
      state.taskGraph.status === 'ok' ? taskSummary(state.taskGraph.value) : null,
    );

    const display = section(
      [icon('settings'), 'Display'],
      checkbox('Group by package', ui.groupByFolder, (v) => {
        ui.groupByFolder = v;
        actions.save();
        actions.renderToolbar();
        actions.renderGraph();
      }),
      layoutDirectionControl(ui.direction, actions.setDirection),
    );
    return [tasksSection, packagesSection, taskActions, display];
  };
}

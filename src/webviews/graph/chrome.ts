// Canvas chrome: floating toolbar, status banner, legend, and empty/loading overlays.
import { executeCommand, h, icon } from '../shared/vscode';
import type { GraphActions, GraphState } from './state';
import { btn, toolButton } from './ui';

export function renderToolbar(el: HTMLElement, state: GraphState, actions: GraphActions): void {
  const { ui } = state;
  el.replaceChildren(
    toolButton('zoom-in', 'Zoom in', actions.zoomIn),
    toolButton('zoom-out', 'Zoom out', actions.zoomOut),
    toolButton('screen-full', 'Fit to screen', actions.fit),
    toolButton('layout', 'Re-run layout', () => actions.runLayout(true)),
    h('span', { class: 'sep' }),
    toolButton('arrow-down', 'Top to bottom', () => actions.setDirection('TB'), ui.direction === 'TB'),
    toolButton('arrow-right', 'Left to right', () => actions.setDirection('LR'), ui.direction === 'LR'),
    toolButton(
      'group-by-ref-type',
      ui.mode === 'packages' ? 'Group by folder' : 'Group by package',
      () => {
        ui.groupByFolder = !ui.groupByFolder;
        actions.save();
        actions.renderToolbar();
        actions.renderSidebar();
        actions.renderGraph();
      },
      ui.groupByFolder,
    ),
    h('span', { class: 'sep' }),
    toolButton('desktop-download', 'Export as PNG', actions.exportPng),
  );
}

function chip(content: Array<Node | string>, onClear?: () => void, title = 'Clear'): HTMLElement {
  const el = h('div', { class: `gv-chip${onClear ? '' : ' plain'}` }, ...content);
  if (onClear) el.append(toolButton('close', title, onClear));
  return el;
}

function traceBannerText(state: GraphState): string {
  const t = state.lastVis?.trace;
  if (!t?.paths.length) return ' — no path found';
  const multi = t.paths.length > 1 ? ` — ${t.paths.length} paths` : '';
  return `${multi}${t.reversed ? ' (reverse direction)' : ''}`;
}

function packageBannerChips(state: GraphState, actions: GraphActions): HTMLElement[] {
  const { ui, graph, affected, affectedBase } = state;
  if (!graph) return [];
  const chips: HTMLElement[] = [];
  if (ui.focus) {
    const depthText = ui.focus.depth ? ` (depth ${ui.focus.depth})` : '';
    chips.push(chip([icon('target'), 'Focused on ', h('b', null, ui.focus.name), depthText], () => actions.setFocus(undefined), 'Clear focus'));
  }
  if (ui.trace) {
    chips.push(chip([icon('git-compare'), h('b', null, ui.trace.from), ' → ', h('b', null, ui.trace.to), traceBannerText(state)], actions.clearTrace, 'Clear path'));
  }
  if (ui.showAffected && affected.status === 'ok') {
    chips.push(chip([icon('git-commit'), `${affected.value.length} affected vs `, h('b', null, affectedBase)], actions.clearAffected, 'Show all packages'));
  }
  const total = graph.packages.filter((p) => ui.showRoot || p.kind !== 'root').length;
  const shown = state.lastVis?.nodes.size ?? 0;
  if (!ui.focus && !ui.trace && shown < total) {
    chips.push(chip([`${shown} of ${total} packages shown`], actions.selectAll, 'Show all'));
  }
  return chips;
}

function taskBannerChips(state: GraphState): HTMLElement[] {
  if (state.taskGraph.status !== 'ok') return [];
  const tasks = state.taskGraph.value.tasks;
  const hits = tasks.filter((t) => t.cacheStatus === 'HIT').length;
  const pkgScope = state.ui.taskPackages.length ? ` in ${state.ui.taskPackages.join(', ')}` : '';
  return [chip([icon('git-merge'), h('b', null, state.ui.taskSelection.join(', ')), pkgScope, ` — ${tasks.length} tasks, ${hits} cached`])];
}

export function renderBanner(el: HTMLElement, state: GraphState, actions: GraphActions): void {
  const chips = state.ui.mode === 'packages' ? packageBannerChips(state, actions) : taskBannerChips(state);
  if (state.toast) chips.push(chip([icon('check'), state.toast]));
  el.replaceChildren(...chips);
}

function legendItem(color: string, label: string, dashed = false): HTMLElement {
  return h('span', null, h('i', { class: `gv-swatch${dashed ? ' dashed' : ''}`, style: { color } }), label);
}

export function renderLegend(el: HTMLElement, state: GraphState, hasElements: boolean): void {
  const { ui, theme } = state;
  if (ui.mode === 'packages') {
    el.replaceChildren(
      legendItem(theme.app, 'app'),
      legendItem(theme.pkg, 'package'),
      ...(ui.showRoot ? [legendItem(theme.root, 'root //', true)] : []),
      ...(ui.showAffected ? [legendItem(theme.affected, 'affected')] : []),
      h('span', null, icon('arrow-right'), 'depends on'),
    );
  } else {
    el.replaceChildren(
      legendItem(theme.hit, 'cache HIT'),
      legendItem(theme.miss, 'cache MISS'),
      legendItem(theme.nocache, 'cache disabled'),
      legendItem(theme.fg, 'persistent ∞', true),
      h('span', null, h('i', { style: { opacity: '0.6' } }, 'Aa'), 'no script (skipped)'),
    );
  }
  el.style.display = hasElements ? '' : 'none';
}

function overlayContent(iconName: string, title: string, text: string | Node, actions: HTMLElement[] = [], spin = false): HTMLElement {
  return h(
    'div',
    null,
    icon(iconName, `big${spin ? ' tc-spinner' : ''}`),
    h('h3', null, title),
    typeof text === 'string' ? h('p', null, text) : text,
    actions.length ? h('div', { class: 'tc-row', style: { justifyContent: 'center' } }, ...actions) : null,
  );
}

function packageOverlay(state: GraphState, hasNodes: boolean, actions: GraphActions): HTMLElement | null {
  if (hasNodes) return null;
  if (state.ui.showAffected && state.affected.status === 'ok' && !state.affected.value.length) {
    return overlayContent('pass', 'No affected packages', `Nothing changed compared to ${state.affectedBase}.`, [btn('Show all packages', actions.clearAffected)]);
  }
  return overlayContent('eye-closed', 'No packages selected', 'Select packages in the sidebar, or show them all.', [btn('Show all packages', actions.selectAll)]);
}

function taskOverlay(state: GraphState, actions: GraphActions): { content: HTMLElement | null; loading?: boolean } {
  const { taskGraph, ui } = state;
  if (taskGraph.status === 'loading') {
    const filterArgs = ui.taskPackages.map((p) => ` --filter=${p}`).join('');
    return {
      loading: true,
      content: overlayContent(
        'loading',
        'Calculating task graph…',
        h('p', null, h('code', null, `turbo run ${ui.taskSelection.join(' ')}${filterArgs} --dry=json`)),
        [],
        true,
      ),
    };
  }
  if (taskGraph.status === 'error') {
    return { content: overlayContent('error', 'Could not compute the task graph', h('pre', null, taskGraph.message), [btn('Retry', () => actions.loadTaskGraph(true), false, 'refresh')]) };
  }
  if (!ui.taskSelection.length) {
    return { content: overlayContent('git-merge', 'Choose tasks', 'Pick one or more tasks in the sidebar to see what turbo would run, in which order, and what is already cached.') };
  }
  if (taskGraph.status === 'ok' && !taskGraph.value.tasks.length) {
    return { content: overlayContent('circle-slash', 'No tasks to run', 'No package in scope defines the selected task(s).') };
  }
  return { content: null };
}

export function renderOverlay(el: HTMLElement, state: GraphState, hasNodes: boolean, actions: GraphActions): void {
  let content: HTMLElement | null = null;
  let loading = false;
  if (state.graph === undefined) {
    content = overlayContent('loading', 'Loading workspace…', '', [], true);
  } else if (state.graph === null) {
    content = overlayContent('warning', 'No Turborepo workspace', 'Open a folder with a root turbo.json to see its package and task graphs.', [
      btn('Refresh', () => executeCommand('turboPilot.refresh'), false, 'refresh'),
    ]);
  } else if (state.ui.mode === 'packages') {
    content = packageOverlay(state, hasNodes, actions);
  } else {
    const res = taskOverlay(state, actions);
    content = res.content;
    loading = !!res.loading;
  }
  el.className = loading ? 'gv-overlay loading' : 'gv-overlay';
  el.replaceChildren(...(content ? [content] : []));
  el.style.display = content ? '' : 'none';
}

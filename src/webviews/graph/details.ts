// Floating details card for a selected package or task node.
import type { GraphPackage, GraphTask } from '../../features/graph/model';
import { executeCommand, h, icon, post } from '../shared/vscode';
import { affectedNames, affectedReason, type GraphActions, type GraphState, pkgByName } from './state';
import { btn, nameChips, toolButton } from './ui';

function detailsHead(title: string, sub: Node | null, badges: Array<HTMLElement | null>, onClose: () => void): HTMLElement {
  return h(
    'div',
    { class: 'gv-details-head' },
    h('div', { class: 'title' }, h('h2', null, title), sub, h('div', { class: 'gv-badges' }, ...badges)),
    toolButton('close', 'Close', onClose),
  );
}

function fileList(items: string[], render?: (s: string) => Node): HTMLElement {
  if (!items.length) return h('div', { class: 'gv-empty-inline' }, 'None');
  return h('div', { class: 'gv-files' }, ...items.map((s) => h('div', { title: s }, render ? render(s) : s)));
}

function monoChips(items: string[]): HTMLElement {
  if (!items.length) return h('div', { class: 'gv-empty-inline' }, 'None');
  return h('div', { class: 'gv-chips' }, ...items.map((item) => h('span', { class: 'gv-tag mono' }, item)));
}

function packageTaskRow(p: GraphPackage, t: GraphPackage['tasks'][number], actions: GraphActions): HTMLElement {
  return h(
    'div',
    { class: 'gv-task-row' },
    icon(t.inTurboJson ? 'symbol-event' : 'terminal', 'tc-muted'),
    h('span', { class: 'name', title: t.command ?? '' }, t.name),
    t.command ? h('span', { class: 'cmd', title: t.command }, t.command) : h('span', { class: 'cmd' }, 'turbo.json only'),
    t.inTurboJson ? toolButton('git-merge', 'Show task graph', () => actions.showTasks([t.name], [p.name])) : null,
    toolButton('play', `Run ${p.name}#${t.name}`, () => actions.send({ type: 'runTask', package: p.name, task: t.name })),
  );
}

function packageDetails(p: GraphPackage, state: GraphState, actions: GraphActions): HTMLElement[] {
  const aff = state.ui.showAffected && affectedNames(state).has(p.name);
  const goTo = (n: string) => {
    actions.ensureNodeVisible(n);
    actions.select(n, true);
  };
  const tasks = p.tasks.length
    ? h('div', null, ...p.tasks.map((t) => packageTaskRow(p, t, actions)))
    : h('div', { class: 'gv-empty-inline' }, 'No scripts or tasks.');
  const isFocused = state.ui.focus?.name === p.name;

  return [
    detailsHead(
      p.name,
      h('div', { class: 'tc-muted' }, p.relativePath || '(workspace root)'),
      [
        h('span', { class: 'tc-badge' }, p.kind),
        p.version ? h('span', { class: 'tc-badge' }, `v${p.version}`) : null,
        aff ? h('span', { class: 'tc-badge warning', title: affectedReason(state, p.name) }, 'affected') : null,
      ],
      () => actions.select(undefined),
    ),
    h(
      'div',
      { class: 'gv-details-body' },
      h(
        'div',
        { class: 'gv-buttons', style: { marginTop: '0' } },
        btn('Details', () => executeCommand('turboPilot.showPackageDetails', p.name), false, 'info'),
        btn('package.json', () => post({ type: 'openFile', path: p.packageJsonPath }), true, 'go-to-file'),
        p.kind !== 'root' ? btn(isFocused ? 'Unfocus' : 'Focus', () => actions.setFocus(isFocused ? undefined : p.name), true, 'target') : null,
      ),
      aff ? h('p', { class: 'gv-note' }, icon('git-commit'), ' ', affectedReason(state, p.name)) : null,
      h('h4', null, `Depends on (${p.dependencies.length})`),
      nameChips(p.dependencies, goTo, 'No internal dependencies.'),
      h('h4', null, `Used by (${p.dependents.length})`),
      nameChips(p.dependents, goTo, 'No internal dependents.'),
      h('h4', null, `Tasks (${p.tasks.length})`),
      tasks,
    ),
  ];
}

function taskStatusBadge(t: GraphTask): HTMLElement {
  if (t.cacheDisabled) return h('span', { class: 'tc-badge' }, 'cache disabled');
  if (t.cacheStatus === 'HIT') {
    const loc = `${t.cacheLocal ? ' · local' : ''}${t.cacheRemote ? ' · remote' : ''}`;
    return h('span', { class: 'tc-badge success' }, `HIT${loc}`);
  }
  return h('span', { class: 'tc-badge warning' }, 'MISS');
}

function taskMetaList(t: GraphTask, turboVersion: string | undefined): HTMLElement {
  const rows: Array<[string, string, string?]> = [['Hash', t.hash, 'gv-hash']];
  if (t.cacheStatus === 'HIT' && t.timeSaved) rows.push(['Time saved', `${(t.timeSaved / 1000).toFixed(1)}s`]);
  if (t.framework) rows.push(['Framework', t.framework]);
  if (t.envMode) rows.push(['Env mode', t.envMode]);
  if (turboVersion) rows.push(['turbo', turboVersion]);
  return h('dl', { class: 'gv-kv', style: { marginTop: '10px' } }, ...rows.flatMap(([k, v, cls]) => [h('dt', null, k), h('dd', cls ? { class: cls } : null, v)]));
}

function taskEnvSection(env: GraphTask['env']): HTMLElement {
  const rows: Array<[string, string[]]> = [
    ['env', env.specified],
    ['configured', env.configured],
    ['inferred', env.inferred],
    ['passThroughEnv', env.passThrough],
  ].filter(([, v]) => v.length > 0) as Array<[string, string[]]>;
  if (!rows.length) return h('div', { class: 'gv-empty-inline' }, 'None');
  return h('dl', { class: 'gv-kv' }, ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', { class: 'mono' }, v.join(', '))]));
}

function taskActionButtons(t: GraphTask, hasPkg: boolean, actions: GraphActions): HTMLElement {
  const logFile = t.logFile;
  return h(
    'div',
    { class: 'gv-buttons', style: { marginTop: '0' } },
    t.command ? btn('Run this task', () => actions.send({ type: 'runTask', package: t.package, task: t.task }), false, 'play') : null,
    logFile ? btn('Log', () => actions.send({ type: 'openLog', path: logFile }), true, 'output') : null,
    hasPkg ? btn('Package', () => executeCommand('turboPilot.showPackageDetails', t.package), true, 'info') : null,
  );
}

function taskDetails(t: GraphTask, state: GraphState, actions: GraphActions): HTMLElement[] {
  const m = state.taskGraph.status === 'ok' ? state.taskGraph.value : undefined;
  const inputs = Object.keys(t.inputs).sort();
  const goTo = (id: string) => actions.select(id, true);
  const logFile = t.logFile;

  return [
    detailsHead(
      t.task,
      h('div', { class: 'tc-muted' }, t.package),
      [
        taskStatusBadge(t),
        t.persistent ? h('span', { class: 'tc-badge' }, 'persistent') : null,
        t.interactive ? h('span', { class: 'tc-badge' }, 'interactive') : null,
        !t.command ? h('span', { class: 'tc-badge', title: 'The package has no such script; turbo skips it.' }, 'no script') : null,
      ],
      () => actions.select(undefined),
    ),
    h(
      'div',
      { class: 'gv-details-body' },
      taskActionButtons(t, pkgByName(state).has(t.package), actions),
      h('h4', null, 'Command'),
      t.command ? h('pre', null, t.command) : h('div', { class: 'gv-empty-inline' }, 'No script in package.json — turbo skips this task.'),
      taskMetaList(t, m?.turboVersion),
      h('h4', null, 'dependsOn'),
      monoChips(t.dependsOn),
      h('h4', null, `Runs after (${t.dependencies.length})`),
      nameChips(t.dependencies, goTo, 'No task dependencies.'),
      h('h4', null, `Required by (${t.dependents.length})`),
      nameChips(t.dependents, goTo, 'Nothing depends on this task.'),
      ...(t.with.length ? [h('h4', null, 'Runs with'), nameChips(t.with, () => undefined, '')] : []),
      h('h4', null, `Inputs (${inputs.length} files)`),
      fileList(inputs, (f) => h('a', { title: `${f}\n${t.inputs[f]}`, onclick: () => actions.send({ type: 'openInput', directory: t.directory, file: f }) }, f)),
      h('h4', null, 'Outputs'),
      monoChips(t.outputs),
      ...(t.expandedOutputs.length ? [h('h4', null, `Cached output files (${t.expandedOutputs.length})`), fileList(t.expandedOutputs)] : []),
      h('h4', null, 'Environment variables'),
      taskEnvSection(t.env),
      ...(logFile ? [h('h4', null, 'Log file'), h('a', { class: 'mono', style: { wordBreak: 'break-all' }, onclick: () => actions.send({ type: 'openLog', path: logFile }) }, logFile)] : []),
    ),
  ];
}

export function renderDetails(el: HTMLElement, state: GraphState, actions: GraphActions): void {
  if (!state.selected || !state.graph) {
    el.className = 'gv-details hidden';
    el.replaceChildren();
    return;
  }
  if (state.ui.mode === 'packages') {
    const p = pkgByName(state).get(state.selected);
    if (!p) return void (el.className = 'gv-details hidden');
    el.className = 'gv-details';
    el.replaceChildren(...packageDetails(p, state, actions));
    return;
  }
  const t = state.taskGraph.status === 'ok' ? state.taskGraph.value.tasks.find((x) => x.id === state.selected) : undefined;
  if (!t) return void (el.className = 'gv-details hidden');
  el.className = 'gv-details';
  el.replaceChildren(...taskDetails(t, state, actions));
}

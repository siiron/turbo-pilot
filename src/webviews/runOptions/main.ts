// Run Options webview entry point: NX Console "Run target"-style form for `turbo run`.
import { defaultRunOptions, displayCommand, filterExpressions, optionsKey } from '../../features/taskRunner/runArgs';
import type { HostToRunOptions, RunOptionsState, RunOptionsToHost } from '../../features/taskRunner/runOptionsProtocol';
import { h, icon, initialState, onMessage, post, ready, vscode } from '../shared/vscode';
import { renderDry } from './dryRunCard';
import { renderFlags, renderOptionsCard } from './flagsCard';
import { renderFilterSummary, renderPackagesCard } from './packagesCard';
import { createViewState, previewArgs, type RunOptionsActions, type RunOptionsRefs, snapshotOptions, type UiState } from './state';
import { card, segmented } from './ui';
import './style.css';

const persisted = vscode.getState<{ ui?: Partial<UiState> }>();
const s = createViewState(initialState<RunOptionsState>(), persisted?.ui);
const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');
const root: HTMLElement = rootEl;
const refs: RunOptionsRefs = {};

const send = (m: RunOptionsToHost) => post(m);
const saveUi = () => vscode.setState({ ui: { collapsed: s.ui.collapsed, onlyModified: s.ui.onlyModified } });

function run(): void {
  if (!s.opts.tasks.filter(Boolean).length) return;
  send({ type: 'run', options: snapshotOptions(s.opts) });
}

function dryRun(): void {
  if (!s.opts.tasks.filter(Boolean).length) return;
  send({ type: 'dryRun', options: snapshotOptions(s.opts) });
}

function onTasksChanged(requestSaved = true): void {
  if (s.opts.scope === 'filter') actions.renderPackages();
  actions.renderPreview();
  if (requestSaved && !s.ui.touched) send({ type: 'requestSaved', tasks: s.opts.tasks });
}

function renderHeader(): HTMLElement {
  refs.version = h('span', { class: 'tc-badge', title: 'Installed turbo version' }, s.st.turboVersion ? `turbo ${s.st.turboVersion}` : 'turbo');
  refs.dryBtn = h('button', { class: 'tc-btn secondary', title: 'turbo run --dry=json: show what would run and its cache status', onclick: dryRun }, icon('beaker'), 'Dry run') as HTMLButtonElement;
  refs.runBtn = h('button', { class: 'tc-btn', title: 'Run in a terminal (Ctrl+Enter)', onclick: run }, icon('play'), 'Run') as HTMLButtonElement;
  return h(
    'div',
    { class: 'tc-header ro-header' },
    h('span', { class: 'ro-title-icon' }, icon('play-circle')),
    h('div', null, h('h1', null, 'Run Turbo Task'), h('div', { class: 'tc-muted ro-sub' }, 'Configure tasks, package filters and flags for ', h('code', null, 'turbo run'), '.')),
    refs.version,
    h('div', { class: 'spacer' }),
    h('button', { class: 'tc-btn secondary', title: 'Copy the full command line', onclick: () => send({ type: 'copy', options: snapshotOptions(s.opts) }) }, icon('copy'), 'Copy command'),
    refs.dryBtn,
    refs.runBtn,
  );
}

function renderTasksCard(): HTMLElement {
  const known = new Set(s.st.turboTasks);
  const other = s.opts.tasks.filter((t) => !known.has(t));
  const chips = s.st.turboTasks.length
    ? h(
        'div',
        { class: 'ro-chips', role: 'group', 'aria-label': 'turbo.json tasks' },
        ...s.st.turboTasks.map((t) => {
          const input = h('input', { type: 'checkbox', checked: s.opts.tasks.includes(t) }) as HTMLInputElement;
          const label = h('label', { class: `ro-chip${s.opts.tasks.includes(t) ? ' on' : ''}` }, input, t);
          input.addEventListener('change', () => {
            const others = s.opts.tasks.filter((x) => !known.has(x));
            const selected = s.st.turboTasks.filter((x) => (x === t ? input.checked : s.opts.tasks.includes(x)));
            s.opts.tasks = [...selected, ...others];
            label.classList.toggle('on', input.checked);
            onTasksChanged();
          });
          return label;
        }),
      )
    : h('div', { class: 'tc-muted' }, 'No tasks defined in turbo.json. ', h('a', { onclick: () => send({ type: 'openTurboJson' }) }, 'Open turbo.json'));

  const otherInput = h('input', {
    type: 'text',
    class: 'ro-wide',
    value: other.join(' '),
    placeholder: 'e.g. web#build //#lint (space separated)',
    list: 'ro-task-suggestions',
    spellcheck: 'false',
  }) as HTMLInputElement;
  otherInput.addEventListener('input', () => {
    const extra = otherInput.value.split(/\s+/).filter(Boolean);
    s.opts.tasks = [...s.st.turboTasks.filter((t) => s.opts.tasks.includes(t)), ...extra];
    onTasksChanged(false);
  });
  otherInput.addEventListener('change', () => onTasksChanged());
  const suggestions = h(
    'datalist',
    { id: 'ro-task-suggestions' },
    ...s.st.packages.flatMap((p) => p.scripts.filter((sc) => s.st.turboTasks.includes(sc)).map((sc) => h('option', { value: `${p.name}#${sc}` }))),
  );

  const modeSeg = segmented<'run' | 'watch'>(
    [
      { value: 'run', label: 'turbo run', icon: 'play' },
      { value: 'watch', label: 'turbo watch', icon: 'eye' },
    ],
    s.opts.watch ? 'watch' : 'run',
    (v) => {
      s.opts.watch = v === 'watch';
      actions.renderFlags();
      actions.renderPreview();
    },
  );

  return card('Tasks', 'checklist', [
    chips,
    h('div', { class: 'tc-field ro-mt' }, h('label', null, 'Other tasks / task ids'), otherInput, suggestions, h('span', { class: 'hint' }, 'Use ', h('code', null, 'pkg#task'), ' to target a single package task, or ', h('code', null, '//#task'), ' for root tasks.')),
    h('div', { class: 'tc-field' }, h('label', null, 'Mode'), modeSeg, h('span', { class: 'hint' }, 'Watch mode re-runs tasks when files change (only a subset of flags applies).')),
  ]);
}

function renderPassThroughCard(): HTMLElement {
  const input = h('input', { type: 'text', class: 'ro-wide mono', value: s.opts.passThrough, placeholder: '--watch --reporter=verbose', spellcheck: 'false' }) as HTMLInputElement;
  input.addEventListener('input', () => {
    s.opts.passThrough = input.value;
    s.ui.touched = true;
    actions.renderPreview();
  });
  return card('Arguments for the task scripts', 'arrow-right', [
    h('div', { class: 'tc-field' }, input, h('span', { class: 'hint' }, 'Passed after ', h('code', null, '--'), ' to every task script that runs.')),
  ]);
}

function previewNotice(valid: boolean): HTMLElement | null {
  if (!valid) return h('div', { class: 'ro-warn' }, icon('warning'), 'Select at least one task.');
  if (s.opts.scope === 'filter' && !filterExpressions(s.opts.filter).length) {
    return h('div', { class: 'ro-note' }, icon('info'), 'No filter specified: the task runs in all packages.');
  }
  return null;
}

function restoredBanner(): HTMLElement | null {
  if (!s.ui.restoredNote) return null;
  const clear = () => {
    s.opts.flags = {};
    s.opts.passThrough = '';
    s.ui.restoredNote = false;
    actions.renderAll();
  };
  return h('div', { class: 'ro-note' }, icon('history'), 'Restored the options you last used for ', h('code', null, optionsKey(s.opts.tasks)), '. ', h('a', { onclick: clear }, 'Clear'));
}

function renderPreview(): void {
  renderFilterSummary(refs.filterSummary, s);
  const { main, defaults, pass } = previewArgs(s.opts, s.st.defaultArgs);
  const base = s.opts.affectedBase || s.st.affectedBaseSetting;
  const env = s.opts.scope === 'affected' && base ? `TURBO_SCM_BASE=${base} ` : '';
  const code = h(
    'code',
    { class: 'ro-preview' },
    env ? h('span', { class: 'ro-env' }, env) : null,
    h('span', { class: 'ro-bin' }, s.st.commandPrefix.join(' ')),
    ' ',
    displayCommand(main),
    defaults.length ? h('span', { class: 'ro-defaults', title: 'Added from settings (turboPilot.uiMode / extraRunArgs)' }, ` ${displayCommand(defaults)}`) : null,
    pass.length ? ` ${displayCommand(pass)}` : null,
  );
  const valid = s.opts.tasks.filter(Boolean).length > 0;
  refs.preview?.replaceChildren(
    h('div', { class: 'ro-preview-bar' }, icon('terminal'), code, h('button', { class: 'ro-icon-btn', title: 'Copy command', onclick: () => send({ type: 'copy', options: snapshotOptions(s.opts) }) }, icon('copy'))),
    previewNotice(valid) ?? '',
    restoredBanner() ?? '',
  );
  if (refs.runBtn) {
    refs.runBtn.disabled = !valid;
    refs.runBtn.replaceChildren(icon(s.opts.watch ? 'eye' : 'play'), s.opts.watch ? 'Watch' : 'Run');
  }
  if (refs.dryBtn) refs.dryBtn.disabled = !valid || s.dry.status === 'loading';
}

function renderAll(): void {
  refs.preview = h('div', { class: 'ro-preview-wrap' });
  refs.packagesCard = h('div');
  refs.dry = h('div');
  root.replaceChildren(
    h(
      'div',
      { class: 'tc-page ro-page' },
      renderHeader(),
      refs.preview,
      h('div', { class: 'ro-body' }, renderTasksCard(), refs.packagesCard, renderOptionsCard(s, refs, actions), renderPassThroughCard(), refs.dry),
    ),
  );
  actions.renderPackages();
  actions.renderFlags();
  renderPreview();
  actions.renderDry();
}

const actions: RunOptionsActions = {
  send,
  saveUi,
  renderAll,
  renderPackages: () => renderPackagesCard(s, refs, actions),
  renderFlags: () => renderFlags(s, refs, actions),
  renderPreview,
  renderDry: () => renderDry(refs.dry, s, actions),
};

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    run();
  }
});

type HostHandlers = { [K in HostToRunOptions['type']]: (msg: Extract<HostToRunOptions, { type: K }>) => void };

const hostHandlers: HostHandlers = {
  init(msg) {
    s.st = msg.state;
    s.opts = defaultRunOptions(s.st.options);
    s.ui.touched = false;
    s.ui.restoredNote = s.st.restored;
    s.dry = { status: 'idle' };
    renderAll();
  },
  version(msg) {
    s.st.turboVersion = msg.turboVersion;
    if (refs.version) refs.version.textContent = `turbo ${msg.turboVersion}`;
  },
  savedOptions(msg) {
    if (msg.options && !s.ui.touched && msg.key === optionsKey(s.opts.tasks)) {
      s.opts.flags = { ...msg.options.flags };
      s.opts.passThrough = msg.options.passThrough ?? '';
      s.ui.restoredNote = true;
      renderAll();
    } else if (!msg.options && s.ui.restoredNote && !s.ui.touched) {
      s.ui.restoredNote = false;
      renderPreview();
    }
  },
  dryRunStart(msg) {
    s.dry = { status: 'loading', command: msg.command };
    actions.renderDry();
    renderPreview();
  },
  dryRunResult(msg) {
    s.dry = { status: 'done', rows: msg.rows, command: msg.command, packages: msg.packages, durationMs: msg.durationMs };
    if (msg.turboVersion && refs.version) refs.version.textContent = `turbo ${msg.turboVersion}`;
    actions.renderDry();
    renderPreview();
  },
  dryRunError(msg) {
    s.dry = { status: 'error', message: msg.message, command: msg.command };
    actions.renderDry();
    renderPreview();
  },
};

onMessage<HostToRunOptions>((msg) => {
  (hostHandlers[msg.type] as (m: HostToRunOptions) => void)(msg);
});

renderAll();
ready();

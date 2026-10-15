// Run Options webview: an NX Console "Run target"-style form for `turbo run`.
import { h, icon, initialState, onMessage, openFile, post, ready, vscode } from '../shared/vscode';
import './style.css';
import {
  buildRunArgs,
  compactFlags,
  defaultRunOptions,
  displayCommand,
  filterExpressions,
  FlagSection,
  FlagSpec,
  FlagValue,
  optionsKey,
  RUN_FLAGS,
  RunOptions,
  RunScope,
  SECTION_TITLES,
} from '../../features/taskRunner/runArgs';
import type { DryRunRow, HostToRunOptions, RunOptionsState, RunOptionsToHost } from '../../features/taskRunner/runOptionsProtocol';

type DryState =
  | { status: 'idle' }
  | { status: 'loading'; command: string }
  | { status: 'error'; message: string; command: string }
  | { status: 'done'; rows: DryRunRow[]; command: string; packages: string[]; durationMs: number };

interface UiState {
  optionSearch: string;
  onlyModified: boolean;
  pkgSearch: string;
  collapsed: Record<string, boolean>;
  /** User changed flags/pass-through manually (don't overwrite with remembered options). */
  touched: boolean;
  restoredNote: boolean;
}

let st: RunOptionsState = initialState<RunOptionsState>();
let opts: RunOptions = defaultRunOptions(st.options);
const persisted = vscode.getState<{ ui?: Partial<UiState> }>();
const ui: UiState = {
  optionSearch: '',
  onlyModified: false,
  pkgSearch: '',
  collapsed: { advanced: true, output: true },
  touched: false,
  restoredNote: st.restored,
  ...(persisted?.ui ?? {}),
};
let dry: DryState = { status: 'idle' };

const send = (m: RunOptionsToHost) => post(m);

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

const root = document.getElementById('root')!;
const refs: Record<string, HTMLElement> = {};

function saveUi() {
  vscode.setState({ ui: { collapsed: ui.collapsed, onlyModified: ui.onlyModified } });
}

function renderAll() {
  root.replaceChildren(
    h(
      'div',
      { class: 'tc-page ro-page' },
      renderHeader(),
      (refs.preview = h('div', { class: 'ro-preview-wrap' })),
      h('div', { class: 'ro-body' }, renderTasksCard(), (refs.packagesCard = h('div')), renderOptionsCard(), renderPassThroughCard(), (refs.dry = h('div'))),
    ),
  );
  renderPackages();
  renderFlags();
  renderPreview();
  renderDry();
}

function renderHeader(): HTMLElement {
  return h(
    'div',
    { class: 'tc-header ro-header' },
    h('span', { class: 'ro-title-icon' }, icon('play-circle')),
    h('div', null, h('h1', null, 'Run Turbo Task'), h('div', { class: 'tc-muted ro-sub' }, 'Configure tasks, package filters and flags for ', h('code', null, 'turbo run'), '.')),
    (refs.version = h('span', { class: 'tc-badge', title: 'Installed turbo version' }, st.turboVersion ? `turbo ${st.turboVersion}` : 'turbo')),
    h('div', { class: 'spacer' }),
    h('button', { class: 'tc-btn secondary', title: 'Copy the full command line', onclick: () => send({ type: 'copy', options: snapshot() }) }, icon('copy'), 'Copy command'),
    (refs.dryBtn = h('button', { class: 'tc-btn secondary', title: 'turbo run --dry=json: show what would run and its cache status', onclick: dryRun }, icon('beaker'), 'Dry run')),
    (refs.runBtn = h('button', { class: 'tc-btn', title: 'Run in a terminal (Ctrl+Enter)', onclick: run }, icon('play'), 'Run')),
  );
}

function card(title: string, iconName: string, body: (HTMLElement | null | false)[], extra?: HTMLElement): HTMLElement {
  return h('section', { class: 'tc-card ro-card' }, h('div', { class: 'ro-card-title' }, icon(iconName), h('h2', null, title), h('div', { class: 'spacer' }), extra ?? null), ...body);
}

// ----- Tasks ---------------------------------------------------------------------------------

function renderTasksCard(): HTMLElement {
  const known = new Set(st.turboTasks);
  const other = opts.tasks.filter((t) => !known.has(t));
  const chips = st.turboTasks.length
    ? h(
        'div',
        { class: 'ro-chips', role: 'group', 'aria-label': 'turbo.json tasks' },
        ...st.turboTasks.map((t) => {
          const input = h('input', { type: 'checkbox', checked: opts.tasks.includes(t) }) as HTMLInputElement;
          input.addEventListener('change', () => {
            const others = opts.tasks.filter((x) => !known.has(x));
            const selected = st.turboTasks.filter((x) => (x === t ? input.checked : opts.tasks.includes(x)));
            opts.tasks = [...selected, ...others];
            label.classList.toggle('on', input.checked);
            onTasksChanged();
          });
          const label = h('label', { class: `ro-chip${opts.tasks.includes(t) ? ' on' : ''}` }, input, t);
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
    opts.tasks = [...st.turboTasks.filter((t) => opts.tasks.includes(t)), ...extra];
    onTasksChanged(false);
  });
  otherInput.addEventListener('change', () => onTasksChanged());
  const suggestions = h(
    'datalist',
    { id: 'ro-task-suggestions' },
    ...st.packages.flatMap((p) => p.scripts.filter((s) => st.turboTasks.includes(s)).map((s) => h('option', { value: `${p.name}#${s}` }))),
  );

  const modeSeg = segmented<'run' | 'watch'>(
    [
      { value: 'run', label: 'turbo run', icon: 'play' },
      { value: 'watch', label: 'turbo watch', icon: 'eye' },
    ],
    opts.watch ? 'watch' : 'run',
    (v) => {
      opts.watch = v === 'watch';
      renderFlags();
      renderPreview();
    },
  );

  return card('Tasks', 'checklist', [
    chips,
    h('div', { class: 'tc-field ro-mt' }, h('label', null, 'Other tasks / task ids'), otherInput, suggestions, h('span', { class: 'hint' }, 'Use ', h('code', null, 'pkg#task'), ' to target a single package task, or ', h('code', null, '//#task'), ' for root tasks.')),
    h('div', { class: 'tc-field' }, h('label', null, 'Mode'), modeSeg, h('span', { class: 'hint' }, 'Watch mode re-runs tasks when files change (only a subset of flags applies).')),
  ]);
}

function onTasksChanged(requestSaved = true) {
  if (opts.scope === 'filter') renderPackages();
  renderPreview();
  if (requestSaved && !ui.touched) send({ type: 'requestSaved', tasks: opts.tasks });
}

// ----- Packages ------------------------------------------------------------------------------

function renderPackages() {
  const el = refs.packagesCard;
  const scopeSeg = segmented<RunScope>(
    [
      { value: 'all', label: 'All packages', icon: 'globe' },
      { value: 'filter', label: 'Filter', icon: 'filter' },
      { value: 'affected', label: 'Affected', icon: 'git-compare' },
    ],
    opts.scope,
    (v) => {
      opts.scope = v;
      renderPackages();
      renderPreview();
    },
  );

  const body: HTMLElement[] = [h('div', { class: 'tc-field' }, scopeSeg)];
  if (opts.scope === 'all') {
    body.push(h('div', { class: 'tc-muted' }, icon('info'), ' Runs the task(s) in every package that defines them (no ', h('code', null, '--filter'), ').'));
  } else if (opts.scope === 'affected') {
    const base = h('input', { type: 'text', value: opts.affectedBase, placeholder: st.affectedBaseSetting || 'main', spellcheck: 'false' }) as HTMLInputElement;
    base.addEventListener('input', () => {
      opts.affectedBase = base.value.trim();
      renderPreview();
    });
    body.push(
      h(
        'div',
        { class: 'tc-field' },
        h('label', null, 'Base ref (TURBO_SCM_BASE)'),
        base,
        h('span', { class: 'hint' }, 'Only packages changed between this ref and HEAD (plus their dependents) run. Defaults to the ', h('code', null, 'turboConsole.affectedBase'), ' setting, or ', h('code', null, 'main'), '.'),
      ),
    );
  } else {
    body.push(renderFilterBuilder());
  }
  el.replaceChildren(card('Packages', 'package', body));
}

function renderFilterBuilder(): HTMLElement {
  const f = opts.filter;
  const pkgs = st.packages;
  const list = h('div', { class: 'ro-pkg-list', role: 'listbox', 'aria-multiselectable': 'true' });
  const renderList = () => {
    const q = ui.pkgSearch.toLowerCase();
    const shown = pkgs.filter((p) => !q || p.name.toLowerCase().includes(q) || p.relativePath.toLowerCase().includes(q));
    list.replaceChildren(
      ...(shown.length
        ? shown.map((p) => {
            const cb = h('input', { type: 'checkbox', checked: f.packages.includes(p.name) }) as HTMLInputElement;
            cb.addEventListener('change', () => {
              f.packages = cb.checked ? [...f.packages, p.name] : f.packages.filter((x) => x !== p.name);
              countEl.textContent = `${f.packages.length} selected`;
              renderPreview();
            });
            const hasTask = opts.tasks.some((t) => p.scripts.includes(t.includes('#') ? t.slice(t.lastIndexOf('#') + 1) : t));
            return h(
              'label',
              { class: `ro-pkg${hasTask || !opts.tasks.length ? '' : ' dim'}`, title: hasTask || !opts.tasks.length ? p.relativePath : 'None of the selected tasks has a script in this package' },
              cb,
              icon(p.isRoot ? 'root-folder' : 'package'),
              h('span', { class: 'ro-pkg-name' }, p.isRoot ? '// (root)' : p.name),
              h('span', { class: 'tc-muted ro-pkg-path' }, p.relativePath || '.'),
            );
          })
        : [h('div', { class: 'tc-muted ro-pad' }, 'No packages match.')]),
    );
  };
  const search = h('input', { type: 'text', placeholder: 'Search packages…', value: ui.pkgSearch, spellcheck: 'false' }) as HTMLInputElement;
  search.addEventListener('input', () => {
    ui.pkgSearch = search.value;
    renderList();
  });
  const countEl = h('span', { class: 'tc-muted' }, `${f.packages.length} selected`);
  const selectAll = h('a', { onclick: () => { f.packages = pkgs.filter((p) => !p.isRoot).map((p) => p.name); renderPackages(); renderPreview(); } }, 'All');
  const selectNone = h('a', { onclick: () => { f.packages = []; renderPackages(); renderPreview(); } }, 'None');
  renderList();

  const mod = (label: string, hint: string, key: 'includeDependencies' | 'includeDependents' | 'excludeSelf', disabled = false) => {
    const cb = h('input', { type: 'checkbox', checked: f[key], disabled }) as HTMLInputElement;
    cb.addEventListener('change', () => {
      f[key] = cb.checked;
      if (key !== 'excludeSelf') renderPackages();
      renderPreview();
    });
    return h('label', { class: `ro-check${disabled ? ' disabled' : ''}`, title: hint }, cb, h('span', null, label), h('code', { class: 'ro-syntax' }, hint));
  };

  const listInput = (label: string, value: string[], placeholder: string, hint: string, set: (v: string[]) => void, multiline = false) => {
    const input = (multiline
      ? h('textarea', { rows: 2, placeholder, spellcheck: 'false' })
      : h('input', { type: 'text', placeholder, spellcheck: 'false', list: label === 'Exclude packages' ? 'ro-pkg-names' : null })) as HTMLInputElement;
    input.value = value.join(multiline ? '\n' : ', ');
    input.addEventListener('input', () => {
      set(input.value.split(multiline ? /\n/ : /[,\s]+/).map((s) => s.trim()).filter(Boolean));
      renderPreview();
    });
    return h('div', { class: 'tc-field' }, h('label', null, label), input, h('span', { class: 'hint' }, hint));
  };
  const git = h('input', { type: 'text', value: f.gitRange, placeholder: 'main...HEAD', spellcheck: 'false' }) as HTMLInputElement;
  git.addEventListener('input', () => {
    f.gitRange = git.value;
    renderPreview();
  });

  return h(
    'div',
    { class: 'ro-filter' },
    h('div', { class: 'ro-row-between' }, h('label', { class: 'ro-label' }, 'Packages'), h('span', { class: 'tc-row' }, countEl, h('span', { class: 'tc-muted' }, '·'), selectAll, selectNone)),
    search,
    list,
    h(
      'div',
      { class: 'ro-mods' },
      mod('Include dependencies', 'pkg...', 'includeDependencies'),
      mod('Include dependents', '...pkg', 'includeDependents'),
      mod('Exclude the selected packages themselves', '^', 'excludeSelf', !(f.includeDependencies || f.includeDependents)),
    ),
    h(
      'div',
      { class: 'ro-grid2' },
      listInput('Directories', f.directories, './apps/*, ./packages/**', 'Packages inside these directories (globs).', (v) => (f.directories = v)),
      h('div', { class: 'tc-field' }, h('label', null, 'Changed in git range'), git, h('span', { class: 'hint' }, 'Packages changed in a commit range, e.g. ', h('code', null, 'main...HEAD'), ' or ', h('code', null, 'HEAD^1'), '.')),
      listInput('Exclude packages', f.excludePackages, 'docs, @repo/config', 'Excluded with ! selectors.', (v) => (f.excludePackages = v)),
      listInput('Custom filters', f.customFilters, '...[origin/main]\n@repo/*', 'Raw --filter expressions, one per line.', (v) => (f.customFilters = v), true),
    ),
    h('datalist', { id: 'ro-pkg-names' }, ...pkgs.filter((p) => !p.isRoot).map((p) => h('option', { value: p.name }))),
    (refs.filterSummary = h('div', { class: 'ro-filter-summary' })),
  );
}

function renderFilterSummary() {
  const el = refs.filterSummary;
  if (!el || !el.isConnected) return;
  const exprs = filterExpressions(opts.filter);
  el.replaceChildren(
    h('span', { class: 'tc-muted' }, 'Resulting filters:'),
    ...(exprs.length ? exprs.map((e) => h('code', { class: 'ro-token' }, `--filter=${e}`)) : [h('span', { class: 'tc-muted' }, 'none (all packages)')]),
  );
}

// ----- Flags ---------------------------------------------------------------------------------

function renderOptionsCard(): HTMLElement {
  const search = h('input', { type: 'search', placeholder: 'Search flags…', value: ui.optionSearch, spellcheck: 'false', class: 'ro-flag-search' }) as HTMLInputElement;
  search.addEventListener('input', () => {
    ui.optionSearch = search.value;
    renderFlags();
  });
  const only = h('input', { type: 'checkbox', checked: ui.onlyModified }) as HTMLInputElement;
  only.addEventListener('change', () => {
    ui.onlyModified = only.checked;
    saveUi();
    renderFlags();
  });
  const reset = h('button', { class: 'tc-btn secondary ro-small', title: 'Clear all flags', onclick: () => { opts.flags = {}; ui.touched = true; renderFlags(); renderPreview(); } }, icon('discard'), 'Reset');
  refs.modifiedCount = h('span', { class: 'tc-badge' });
  return card(
    'Flags',
    'settings',
    [
      h('div', { class: 'ro-flag-toolbar' }, search, h('label', { class: 'ro-check' }, only, 'Show only modified'), reset),
      (refs.flags = h('div', { class: 'ro-flags' })),
    ],
    refs.modifiedCount,
  );
}

function flagModified(spec: FlagSpec): boolean {
  return spec.name in compactFlags({ [spec.name]: opts.flags[spec.name] });
}

function renderFlags() {
  const q = ui.optionSearch.trim().toLowerCase();
  const sections: FlagSection[] = ['common', 'caching', 'output', 'advanced'];
  const blocks: HTMLElement[] = [];
  for (const section of sections) {
    const specs = RUN_FLAGS.filter(
      (s) =>
        s.section === section &&
        (!q || s.name.includes(q) || s.description.toLowerCase().includes(q)) &&
        (!ui.onlyModified || flagModified(s)),
    );
    if (!specs.length) continue;
    const modified = specs.filter(flagModified).length;
    const collapsed = !q && !ui.onlyModified && !!ui.collapsed[section];
    const header = h(
      'button',
      {
        class: 'ro-section-head',
        'aria-expanded': String(!collapsed),
        onclick: () => {
          ui.collapsed[section] = !collapsed;
          saveUi();
          renderFlags();
        },
      },
      icon(collapsed ? 'chevron-right' : 'chevron-down'),
      h('span', null, SECTION_TITLES[section]),
      h('span', { class: 'tc-muted' }, `${specs.length}`),
      modified ? h('span', { class: 'tc-badge' }, `${modified} set`) : null,
    );
    blocks.push(h('div', { class: 'ro-section' }, header, collapsed ? null : h('div', { class: 'ro-flag-rows' }, ...specs.map(renderFlag))));
  }
  refs.flags.replaceChildren(...(blocks.length ? blocks : [h('div', { class: 'tc-empty ro-pad' }, ui.onlyModified ? 'No flags modified yet.' : 'No flags match your search.')]))
  updateModifiedCount();
}

function updateModifiedCount() {
  const n = Object.keys(compactFlags(opts.flags)).length;
  refs.modifiedCount.textContent = n ? `${n} modified` : 'defaults';
  refs.modifiedCount.classList.toggle('ro-dim-badge', !n);
}

function setFlag(spec: FlagSpec, value: FlagValue | undefined, row: HTMLElement) {
  if (value === undefined || value === '' || value === false) delete opts.flags[spec.name];
  else opts.flags[spec.name] = value;
  ui.touched = true;
  row.classList.toggle('modified', flagModified(spec));
  updateModifiedCount();
  renderPreview();
}

function renderFlag(spec: FlagSpec): HTMLElement {
  const value = opts.flags[spec.name];
  const inactive = !!opts.watch && !spec.watch;
  const row = h('div', { class: `ro-flag${flagModified(spec) ? ' modified' : ''}${inactive ? ' inactive' : ''}` });
  const id = `flag-${spec.name}`;
  let control: HTMLElement;
  switch (spec.type) {
    case 'boolean': {
      const cb = h('input', { type: 'checkbox', id, checked: value === true }) as HTMLInputElement;
      cb.addEventListener('change', () => setFlag(spec, cb.checked, row));
      control = cb;
      break;
    }
    case 'enum': {
      const sel = h(
        'select',
        { id },
        h('option', { value: '' }, spec.defaultValue ? `default (${spec.defaultValue})` : spec.name === 'ui' ? 'from settings' : 'not set'),
        ...(spec.choices ?? []).map((c) => h('option', { value: c, selected: value === c }, c)),
      ) as HTMLSelectElement;
      sel.addEventListener('change', () => setFlag(spec, sel.value || undefined, row));
      control = sel;
      break;
    }
    case 'number':
    case 'string': {
      const listId = spec.suggestions ? `${id}-list` : null;
      const input = h('input', {
        type: spec.type === 'number' ? 'number' : 'text',
        id,
        min: spec.type === 'number' ? '0' : null,
        value: value === undefined || value === true ? '' : String(value),
        placeholder: spec.placeholder ?? (spec.defaultValue ? `default: ${spec.defaultValue}` : ''),
        list: listId,
        spellcheck: 'false',
      }) as HTMLInputElement;
      input.addEventListener('input', () => setFlag(spec, input.value.trim() ? (spec.type === 'number' ? Number(input.value) : input.value) : undefined, row));
      control = h('div', null, input, listId ? h('datalist', { id: listId }, ...(spec.suggestions ?? []).map((s) => h('option', { value: s }))) : null);
      break;
    }
    case 'optional': {
      const on = value !== undefined && value !== false;
      const cb = h('input', { type: 'checkbox', id, checked: on, title: 'Enable flag' }) as HTMLInputElement;
      const listId = spec.suggestions ? `${id}-list` : null;
      const input = h('input', {
        type: 'text',
        value: typeof value === 'string' ? value : '',
        placeholder: spec.placeholder ? `optional: ${spec.placeholder}` : 'optional value',
        disabled: !on,
        list: listId,
        spellcheck: 'false',
      }) as HTMLInputElement;
      const update = () => {
        input.disabled = !cb.checked;
        setFlag(spec, cb.checked ? input.value.trim() || true : undefined, row);
      };
      cb.addEventListener('change', update);
      input.addEventListener('input', update);
      control = h('div', { class: 'ro-optional' }, cb, input, listId ? h('datalist', { id: listId }, ...(spec.suggestions ?? []).map((s) => h('option', { value: s }))) : null);
      break;
    }
  }
  row.append(
    h(
      'div',
      { class: 'ro-flag-meta' },
      h(
        'label',
        { for: id, class: 'ro-flag-name' },
        h('code', null, `--${spec.name}`),
        spec.deprecated ? h('span', { class: 'tc-badge warning' }, 'deprecated') : null,
        spec.global ? h('span', { class: 'tc-badge ro-dim-badge', title: 'Global turbo flag' }, 'global') : null,
        inactive ? h('span', { class: 'tc-badge ro-dim-badge', title: 'Not supported by turbo watch; ignored' }, 'run only') : null,
      ),
      h('div', { class: 'ro-flag-desc' }, spec.description),
    ),
    h('div', { class: 'ro-flag-control' }, control),
  );
  return row;
}

// ----- Pass-through --------------------------------------------------------------------------

function renderPassThroughCard(): HTMLElement {
  const input = h('input', { type: 'text', class: 'ro-wide mono', value: opts.passThrough, placeholder: '--watch --reporter=verbose', spellcheck: 'false' }) as HTMLInputElement;
  input.addEventListener('input', () => {
    opts.passThrough = input.value;
    ui.touched = true;
    renderPreview();
  });
  return card('Arguments for the task scripts', 'arrow-right', [
    h('div', { class: 'tc-field' }, input, h('span', { class: 'hint' }, 'Passed after ', h('code', null, '--'), ' to every task script that runs.')),
  ]);
}

// ----- Preview -------------------------------------------------------------------------------

function previewArgs(): { main: string[]; defaults: string[]; pass: string[] } {
  const args = buildRunArgs(opts);
  const idx = args.indexOf('--');
  const main = idx < 0 ? args : args.slice(0, idx);
  const pass = idx < 0 ? [] : args.slice(idx);
  const defaults = st.defaultArgs.filter((a) => !(a.startsWith('--ui') && main.some((m) => m.startsWith('--ui'))) && !main.includes(a));
  return { main, defaults, pass };
}

function renderPreview() {
  renderFilterSummary();
  const { main, defaults, pass } = previewArgs();
  const base = opts.affectedBase || st.affectedBaseSetting;
  const env = opts.scope === 'affected' && base ? `TURBO_SCM_BASE=${base} ` : '';
  const code = h(
    'code',
    { class: 'ro-preview' },
    env ? h('span', { class: 'ro-env' }, env) : null,
    h('span', { class: 'ro-bin' }, st.commandPrefix.join(' ')),
    ' ',
    displayCommand(main),
    defaults.length ? h('span', { class: 'ro-defaults', title: 'Added from settings (turboConsole.uiMode / extraRunArgs)' }, ' ' + displayCommand(defaults)) : null,
    pass.length ? ' ' + displayCommand(pass) : null,
  );
  const valid = opts.tasks.filter(Boolean).length > 0;
  const warn =
    !valid
      ? h('div', { class: 'ro-warn' }, icon('warning'), 'Select at least one task.')
      : opts.scope === 'filter' && !filterExpressions(opts.filter).length
        ? h('div', { class: 'ro-note' }, icon('info'), 'No filter specified: the task runs in all packages.')
        : null;
  const restored = ui.restoredNote ? h('div', { class: 'ro-note' }, icon('history'), 'Restored the options you last used for ', h('code', null, optionsKey(opts.tasks)), '. ', h('a', { onclick: () => { opts.flags = {}; opts.passThrough = ''; ui.restoredNote = false; renderAll(); } }, 'Clear')) : null;
  refs.preview.replaceChildren(
    h('div', { class: 'ro-preview-bar' }, icon('terminal'), code, h('button', { class: 'ro-icon-btn', title: 'Copy command', onclick: () => send({ type: 'copy', options: snapshot() }) }, icon('copy'))),
    warn ?? '',
    restored ?? '',
  );
  (refs.runBtn as HTMLButtonElement).disabled = !valid;
  (refs.dryBtn as HTMLButtonElement).disabled = !valid || dry.status === 'loading';
  (refs.runBtn as HTMLElement).replaceChildren(icon(opts.watch ? 'eye' : 'play'), opts.watch ? 'Watch' : 'Run');
}

// ----- Dry run -------------------------------------------------------------------------------

function renderDry() {
  const el = refs.dry;
  if (dry.status === 'idle') {
    el.replaceChildren();
    return;
  }
  const close = h('button', { class: 'ro-icon-btn', title: 'Close', onclick: () => { dry = { status: 'idle' }; renderDry(); } }, icon('close'));
  if (dry.status === 'loading') {
    el.replaceChildren(card('Dry run', 'beaker', [h('div', { class: 'ro-loading' }, icon('loading', 'tc-spinner codicon-modifier-spin'), h('span', null, 'Computing task graph…')), h('code', { class: 'ro-cmd-small' }, dry.command)]));
    return;
  }
  if (dry.status === 'error') {
    el.replaceChildren(card('Dry run failed', 'error', [h('pre', { class: 'ro-error' }, dry.message), h('code', { class: 'ro-cmd-small' }, dry.command)], close));
    return;
  }
  const rows = dry.rows;
  const hits = rows.filter((r) => r.cacheStatus === 'HIT').length;
  const noCommand = rows.filter((r) => r.command === '<NONEXISTENT>').length;
  const summary = h(
    'div',
    { class: 'tc-row ro-dry-summary' },
    h('span', { class: 'tc-badge' }, `${rows.length} task${rows.length === 1 ? '' : 's'}`),
    h('span', { class: 'tc-badge success' }, icon('database'), `${hits} cached`),
    h('span', { class: 'tc-badge warning' }, icon('debug-restart'), `${rows.length - hits - noCommand} to run`),
    noCommand ? h('span', { class: 'tc-badge ro-dim-badge', title: 'Tasks without a script in the package' }, `${noCommand} no-op`) : null,
    h('span', { class: 'tc-muted' }, `${dry.packages.length} package${dry.packages.length === 1 ? '' : 's'} · ${(dry.durationMs / 1000).toFixed(1)}s`),
  );
  const table = rows.length
    ? h(
        'div',
        { class: 'ro-table-wrap' },
        h(
          'table',
          { class: 'tc-table ro-dry-table' },
          h('thead', null, h('tr', null, h('th', null, 'Task'), h('th', null, 'Cache'), h('th', null, 'Hash'), h('th', null, 'Depends on'), h('th', null, 'Command'))),
          h(
            'tbody',
            null,
            ...rows.map((r) => {
              const none = r.command === '<NONEXISTENT>';
              return h(
                'tr',
                { class: none ? 'ro-none' : '' },
                h('td', null, h('a', { title: `Open ${r.directory || '.'}/package.json`, onclick: () => r.packageJsonPath && openFile(r.packageJsonPath) }, r.taskId)),
                h(
                  'td',
                  null,
                  none
                    ? h('span', { class: 'tc-badge ro-dim-badge' }, 'no script')
                    : r.cacheStatus === 'HIT'
                      ? h('span', { class: 'tc-badge success', title: `Cache hit${r.cacheSource ? ` (${r.cacheSource})` : ''}${r.timeSaved ? ` · saves ${(r.timeSaved / 1000).toFixed(1)}s` : ''}` }, icon('pass'), 'HIT')
                      : h('span', { class: 'tc-badge warning' }, icon('circle-large-outline'), r.cacheStatus),
                ),
                h('td', null, h('code', { class: 'ro-hash', title: r.hash }, r.hash.slice(0, 12))),
                h('td', null, r.dependencies.length ? h('div', { class: 'ro-deps' }, ...r.dependencies.map((d) => h('code', { class: 'ro-token' }, d))) : h('span', { class: 'tc-muted' }, '—')),
                h('td', null, none ? h('span', { class: 'tc-muted' }, '—') : h('code', { class: 'ro-cmd' }, r.command)),
              );
            }),
          ),
        ),
      )
    : h('div', { class: 'tc-empty' }, 'No tasks would run. Check the task names and filters.');
  el.replaceChildren(card('Dry run result', 'beaker', [summary, table, h('code', { class: 'ro-cmd-small' }, dry.command)], close));
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ---------------------------------------------------------------------------------------------
// Helpers / actions
// ---------------------------------------------------------------------------------------------

function segmented<T extends string>(items: { value: T; label: string; icon: string }[], current: T, onChange: (v: T) => void): HTMLElement {
  const wrap = h('div', { class: 'ro-seg', role: 'radiogroup' });
  const buttons = items.map((it) => {
    const b = h('button', { class: `ro-seg-btn${it.value === current ? ' active' : ''}`, role: 'radio', 'aria-checked': String(it.value === current) }, icon(it.icon), it.label);
    b.addEventListener('click', () => {
      buttons.forEach((x) => {
        x.classList.toggle('active', x === b);
        x.setAttribute('aria-checked', String(x === b));
      });
      onChange(it.value);
    });
    return b;
  });
  wrap.append(...buttons);
  return wrap;
}

function snapshot(): RunOptions {
  return JSON.parse(JSON.stringify({ ...opts, flags: compactFlags(opts.flags) }));
}

function run() {
  if (!opts.tasks.filter(Boolean).length) return;
  send({ type: 'run', options: snapshot() });
}

function dryRun() {
  if (!opts.tasks.filter(Boolean).length) return;
  send({ type: 'dryRun', options: snapshot() });
}

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    run();
  }
});

onMessage<HostToRunOptions>((msg) => {
  switch (msg.type) {
    case 'init':
      st = msg.state;
      opts = defaultRunOptions(st.options);
      ui.touched = false;
      ui.restoredNote = st.restored;
      dry = { status: 'idle' };
      renderAll();
      break;
    case 'version':
      st.turboVersion = msg.turboVersion;
      if (refs.version) refs.version.textContent = `turbo ${msg.turboVersion}`;
      break;
    case 'savedOptions':
      if (msg.options && !ui.touched && msg.key === optionsKey(opts.tasks)) {
        opts.flags = { ...msg.options.flags };
        opts.passThrough = msg.options.passThrough ?? '';
        ui.restoredNote = true;
        renderAll();
      } else if (!msg.options && ui.restoredNote && !ui.touched) {
        ui.restoredNote = false;
        renderPreview();
      }
      break;
    case 'dryRunStart':
      dry = { status: 'loading', command: msg.command };
      renderDry();
      renderPreview();
      break;
    case 'dryRunResult':
      dry = { status: 'done', rows: msg.rows, command: msg.command, packages: msg.packages, durationMs: msg.durationMs };
      if (msg.turboVersion && refs.version) refs.version.textContent = `turbo ${msg.turboVersion}`;
      renderDry();
      renderPreview();
      break;
    case 'dryRunError':
      dry = { status: 'error', message: msg.message, command: msg.command };
      renderDry();
      renderPreview();
      break;
  }
});

renderAll();
ready();

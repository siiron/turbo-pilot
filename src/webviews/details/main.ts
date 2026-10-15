import { executeCommand, h, icon, onMessage, openFile, post, ready, vscode } from '../shared/vscode';
import type { DependencyRow, DependsOnRef, DetailsTask, PackageDetailsModel } from '../../features/details/model';
import type { DetailsHostMessage, DetailsWebviewMessage } from '../../features/details/protocol';
import type { GraphTask } from '../../features/graph/model';
import './style.css';

interface ViewState {
  closed: string[];
  depFilter: string;
}

const view: ViewState = { closed: [], depFilter: '', ...(vscode.getState<ViewState>() ?? {}) };
let model: PackageDetailsModel | null | undefined;
let missing: string | undefined;
type CacheState = { status: 'idle' } | { status: 'loading' } | { status: 'ok'; tasks: Record<string, GraphTask>; turboVersion?: string; at: number } | { status: 'error'; message: string };
let cache: CacheState = { status: 'idle' };

const root = document.getElementById('root')!;
const send = (m: DetailsWebviewMessage) => post(m);
const save = () => vscode.setState(view);

function btn(label: string, onclick: () => void, opts: { secondary?: boolean; icon?: string; title?: string; disabled?: boolean } = {}) {
  return h(
    'button',
    { class: `tc-btn${opts.secondary ? ' secondary' : ''}`, onclick, title: opts.title, disabled: opts.disabled },
    opts.icon ? icon(opts.icon, opts.icon === 'loading' ? 'tc-spinner' : '') : null,
    label,
  );
}

function iconBtn(name: string, title: string, onclick: (e: MouseEvent) => void) {
  return h(
    'button',
    {
      class: 'pd-icon-btn',
      title,
      'aria-label': title,
      onclick: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        onclick(e);
      },
    },
    icon(name),
  );
}

const badge = (text: string, kind = '', title?: string) => h('span', { class: `tc-badge ${kind}`.trim(), title }, text);
const chip = (text: string, opts: { onclick?: () => void; title?: string; icon?: string } = {}) =>
  h('span', { class: `pd-chip${opts.onclick ? ' link' : ''}`, title: opts.title, onclick: opts.onclick }, opts.icon ? icon(opts.icon) : null, text);
const isRoot = (m: PackageDetailsModel) => m.isRoot || m.name === '//';
const taskRef = (m: PackageDetailsModel, task: string) => `${m.name}#${task}`;

// ------------------------------------------------------------------------------------------------

function render() {
  const scroll = window.scrollY;
  if (model === undefined) {
    root.replaceChildren(h('div', { class: 'tc-empty' }, icon('loading', 'tc-spinner'), ' Loading package…'));
    return;
  }
  if (model === null) {
    root.replaceChildren(
      h('div', { class: 'tc-empty' }, h('p', null, icon('warning'), ' ', missing ?? 'Package not found.'), btn('Refresh workspace', () => send({ type: 'refresh' }), { icon: 'refresh', secondary: true })),
    );
    return;
  }
  const m = model;
  const page = h(
    'div',
    { class: 'pd-page' },
    header(m),
    nav(m),
    tasksSection(m),
    depsSection(m),
    externalSection(m),
    m.packageTurboJson ? packageTurboSection(m) : null,
  );
  root.replaceChildren(page);
  window.scrollTo(0, scroll);
}

function header(m: PackageDetailsModel) {
  const kindIcon = m.kind === 'app' ? 'device-desktop' : m.kind === 'root' ? 'root-folder' : 'package';
  return h(
    'div',
    { class: 'pd-header' },
    icon(kindIcon, `pd-icon ${m.kind}`),
    h(
      'div',
      { class: 'pd-title' },
      h(
        'h1',
        null,
        isRoot(m) ? 'Workspace root' : m.name,
        isRoot(m) ? h('code', null, '//') : null,
        m.version ? badge(`v${m.version}`) : null,
        badge(m.kind),
        m.private ? badge('private', '', 'package.json "private": true') : null,
      ),
      h(
        'div',
        { class: 'pd-meta' },
        h('a', { title: 'Reveal folder in Explorer', onclick: () => send({ type: 'revealFolder' }) }, icon('folder'), m.relativePath || '.'),
        h('a', { title: m.packageJsonPath, onclick: () => openFile(m.packageJsonPath) }, icon('json'), 'package.json'),
        m.packageTurboJson ? h('a', { title: m.packageTurboJson.path, onclick: () => openFile(m.packageTurboJson!.path) }, icon('settings'), 'turbo.json') : null,
        h('span', { title: 'Package manager' }, icon('tools'), m.packageManager),
      ),
      m.description ? h('p', { class: 'pd-desc' }, m.description) : null,
    ),
    h(
      'div',
      { class: 'pd-actions' },
      !isRoot(m) ? btn('View in graph', () => executeCommand('turboConsole.focusPackageInGraph', m.name), { icon: 'type-hierarchy' }) : null,
      cacheButton(),
    ),
  );
}

function cacheButton() {
  if (cache.status === 'loading') return btn('Loading cache info…', () => undefined, { icon: 'loading', secondary: true, disabled: true });
  const loaded = cache.status === 'ok';
  return btn(loaded ? 'Reload cache info' : 'Load cache info', () => send({ type: 'loadCache' }), {
    icon: loaded ? 'refresh' : 'database',
    secondary: true,
    title: 'Dry-run this package\'s tasks (turbo run --dry=json) to show hashes, cache status, inputs and outputs',
  });
}

function nav(m: PackageDetailsModel) {
  const link = (id: string, label: string, count?: number) =>
    h(
      'a',
      { onclick: () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }) },
      label,
      count !== undefined ? h('span', { class: 'count' }, String(count)) : null,
    );
  return h(
    'nav',
    { class: 'pd-nav' },
    link('tasks', 'Tasks', m.tasks.length),
    link('deps', 'Workspace dependencies', m.internalDependencies.length + m.dependents.length),
    link('external', 'External dependencies', m.externalDependencies.length),
    m.packageTurboJson ? link('pkg-turbo', 'Package turbo.json') : null,
  );
}

// ------------------------------------------------------------------------------------------------
// Tasks

function tasksSection(m: PackageDetailsModel) {
  const allClosed = m.tasks.every((t) => view.closed.includes(t.name));
  const head = h(
    'div',
    { class: 'pd-section-head' },
    h('h2', null, icon('checklist'), 'Tasks'),
    h('span', { class: 'spacer' }),
    m.tasks.length
      ? h(
          'a',
          {
            onclick: () => {
              view.closed = allClosed ? [] : m.tasks.map((t) => t.name);
              save();
              render();
            },
          },
          allClosed ? 'Expand all' : 'Collapse all',
        )
      : null,
  );
  const banners: HTMLElement[] = [];
  if (cache.status === 'error') banners.push(h('div', { class: 'pd-banner error' }, icon('error'), h('div', null, h('b', null, 'Could not load cache info. '), cache.message)));
  if (cache.status === 'ok') {
    const vals = Object.values(cache.tasks);
    const hits = vals.filter((t) => t.cacheStatus === 'HIT').length;
    banners.push(
      h(
        'div',
        { class: 'pd-banner info' },
        icon('database'),
        h('div', null, `Cache info from turbo ${cache.turboVersion ?? ''} dry run at ${new Date(cache.at).toLocaleTimeString()}: ${hits} of ${vals.length} task(s) cached.`),
      ),
    );
  }
  const cards = m.tasks.length ? m.tasks.map((t) => taskCard(m, t)) : [h('div', { class: 'pd-empty' }, 'This package has no scripts and no turbo.json tasks.')];
  return h('section', { class: 'pd-section', id: 'tasks' }, head, ...banners, ...cards);
}

function taskCard(m: PackageDetailsModel, t: DetailsTask) {
  const info = cache.status === 'ok' ? cache.tasks[t.name] : undefined;
  const card = h('details', { class: 'pd-task', id: `task-${t.name}` }) as HTMLDetailsElement;
  card.open = !view.closed.includes(t.name);
  card.addEventListener('toggle', () => {
    const set = new Set(view.closed);
    if (card.open) set.delete(t.name);
    else set.add(t.name);
    view.closed = [...set];
    save();
  });
  const badges: HTMLElement[] = [];
  if (!t.inTurboJson) badges.push(badge('not in turbo.json', 'warning', 'Plain package.json script: turbo does not orchestrate or cache it'));
  else if (!t.cache) badges.push(badge('cache: false', '', 'Turbo never caches this task'));
  else badges.push(badge('cacheable', 'success', 'Turbo caches the outputs of this task'));
  if (t.persistent) badges.push(badge('persistent', '', 'Long-running task (dev server / watcher)'));
  if (t.interactive) badges.push(badge('interactive', '', 'Accepts stdin'));
  if (t.inTurboJson && !t.command) badges.push(badge('no script', '', 'turbo.json defines the task but this package has no such script'));
  if (info && !info.cacheDisabled) {
    badges.push(badge(info.cacheStatus === 'HIT' ? 'HIT' : 'MISS', info.cacheStatus === 'HIT' ? 'success' : 'warning', info.cacheStatus === 'HIT' ? `Cached${info.cacheLocal ? ' locally' : ''}${info.cacheRemote ? ' remotely' : ''}` : 'Not cached: running would execute the task'));
  }

  const summary = h(
    'summary',
    null,
    icon('chevron-right', 'chev'),
    h('span', { class: 'name' }, t.name),
    ...badges,
    h('span', { class: 'cmd', title: t.command ?? '' }, t.command ?? ''),
    h(
      'span',
      { class: 'pd-btns' },
      t.command || t.inTurboJson ? iconBtn('play', `Run ${taskRef(m, t.name)}`, () => send({ type: 'run', task: t.name })) : null,
      t.inTurboJson ? iconBtn('settings-gear', 'Run with options…', () => executeCommand('turboConsole.runPackageTaskWithOptions', taskRef(m, t.name))) : null,
      t.inTurboJson ? iconBtn('git-merge', 'Show task graph', () => executeCommand('turboConsole.showTaskGraphForTask', taskRef(m, t.name))) : null,
    ),
  );

  const body = h('div', { class: 'pd-task-body' });
  body.append(
    h(
      'div',
      { class: 'pd-cmd' },
      h('div', { class: 'tc-muted' }, 'Command'),
      t.command
        ? h('pre', null, t.command)
        : h('div', { class: 'pd-empty' }, t.inTurboJson ? 'No script in package.json — turbo will skip this task for this package.' : 'No command.'),
    ),
  );
  if (t.inTurboJson) body.append(definitionList(m, t));
  else
    body.append(
      h(
        'p',
        { class: 'tc-muted' },
        icon('info'),
        ' This script is not configured in turbo.json, so ',
        h('code', null, 'turbo run'),
        ' will not run it. Add a ',
        h('code', null, `"${t.name}"`),
        ' task to turbo.json to cache and orchestrate it. ',
        h('a', { onclick: () => openFile(m.rootTurboJsonPath) }, 'Open turbo.json'),
      ),
    );
  if (info) body.append(cacheBlock(m, info));
  card.append(summary, body);
  return card;
}

function dependsOnChip(m: PackageDetailsModel, d: DependsOnRef) {
  if (d.kind === 'topological')
    return chip(d.raw, { icon: 'arrow-up', title: d.description + ' (click: task graph)', onclick: () => executeCommand('turboConsole.showTaskGraphForTask', taskRef(m, d.task)) });
  if (d.kind === 'same')
    return chip(d.raw, {
      icon: 'arrow-right',
      title: d.description,
      onclick: () => {
        const el = document.getElementById(`task-${d.task}`) as HTMLDetailsElement | null;
        if (!el) return;
        el.open = true;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), 1200);
      },
    });
  return chip(d.raw, { icon: 'package', title: d.description + ' (click: open package details)', onclick: () => executeCommand('turboConsole.showPackageDetails', d.package) });
}

function chips(values: string[] | undefined, empty: string | HTMLElement) {
  if (!values || !values.length) return typeof empty === 'string' ? h('span', { class: 'default' }, empty) : empty;
  return h('div', { class: 'pd-chips' }, ...values.map((v) => chip(v)));
}

function definitionList(m: PackageDetailsModel, t: DetailsTask) {
  const d = t.definition ?? {};
  const rows: Array<[string, Node | string, string?]> = [];
  rows.push([
    'dependsOn',
    t.dependsOn.length ? h('div', { class: 'pd-chips' }, ...t.dependsOn.map((x) => dependsOnChip(m, x))) : h('span', { class: 'default' }, 'none — runs immediately'),
    'Tasks that must complete before this one',
  ]);
  rows.push(['inputs', chips(d.inputs as string[] | undefined, 'default — all git-tracked files in the package'), 'Files considered for the cache hash']);
  rows.push(['outputs', chips(d.outputs as string[] | undefined, 'none — only logs are cached'), 'Files cached and restored']);
  rows.push(['cache', d.cache === undefined ? h('span', { class: 'default' }, 'true (default)') : String(d.cache)]);
  if (d.persistent !== undefined) rows.push(['persistent', String(d.persistent)]);
  if (d.interactive !== undefined) rows.push(['interactive', String(d.interactive)]);
  if (d.interruptible !== undefined) rows.push(['interruptible', String(d.interruptible)]);
  if (d.env !== undefined) rows.push(['env', chips(d.env, 'none'), 'Environment variables included in the hash']);
  if (d.passThroughEnv !== undefined) rows.push(['passThroughEnv', chips(d.passThroughEnv ?? [], 'none'), 'Available to the task but not hashed']);
  if (d.outputLogs !== undefined) rows.push(['outputLogs', String(d.outputLogs)]);
  if (d.with !== undefined) rows.push(['with', chips(d.with, 'none'), 'Tasks that run alongside this one']);
  if (typeof d.description === 'string') rows.push(['description', d.description]);
  const known = new Set(['dependsOn', 'inputs', 'outputs', 'cache', 'persistent', 'interactive', 'interruptible', 'env', 'passThroughEnv', 'outputLogs', 'with', 'description']);
  for (const [k, v] of Object.entries(d)) if (!known.has(k)) rows.push([k, h('code', null, JSON.stringify(v))]);
  rows.push([
    'defined in',
    h(
      'div',
      { class: 'pd-chips' },
      ...t.sources.map((s) =>
        chip(`${s.scope === 'root' ? 'turbo.json' : `${m.relativePath}/turbo.json`} → "${s.key}"`, {
          icon: 'go-to-file',
          title: `${s.file}${s.line !== undefined ? `:${s.line + 1}` : ''}`,
          onclick: () => openFile(s.file, s.line),
        }),
      ),
    ),
  ]);
  return h(
    'dl',
    { class: 'pd-kv' },
    ...rows.flatMap(([k, v, title]) => [h('dt', { title }, k), h('dd', null, v)]),
  );
}

function cacheBlock(m: PackageDetailsModel, info: GraphTask) {
  const inputs = Object.entries(info.inputs).sort(([a], [b]) => a.localeCompare(b));
  const status = info.cacheDisabled ? 'caching disabled' : info.cacheStatus === 'HIT' ? `HIT${info.cacheLocal ? ' (local)' : ''}${info.cacheRemote ? ' (remote)' : ''}` : 'MISS';
  const envAll = [...info.env.specified, ...info.env.configured, ...info.env.inferred];
  return h(
    'div',
    { class: 'pd-cache' },
    h('h4', null, icon('database'), 'Cache'),
    h(
      'dl',
      { class: 'pd-kv', style: { marginTop: '0' } },
      h('dt', null, 'status'),
      h('dd', null, status, info.cacheStatus === 'HIT' && info.timeSaved ? h('span', { class: 'tc-muted' }, ` — saves ${(info.timeSaved / 1000).toFixed(1)}s`) : null),
      h('dt', null, 'hash'),
      h('dd', null, h('code', null, info.hash)),
      h('dt', null, 'inputs'),
      h(
        'dd',
        null,
        inputs.length
          ? h(
              'details',
              { class: 'pd-collapsible' },
              h('summary', null, `${inputs.length} file${inputs.length === 1 ? '' : 's'}`),
              h(
                'div',
                { class: 'pd-files' },
                ...inputs.map(([file, hash]) =>
                  h('div', null, h('a', { title: file, onclick: () => send({ type: 'openRelative', directory: info.directory, file }) }, file), h('span', { class: 'hash' }, hash.slice(0, 10))),
                ),
              ),
            )
          : h('span', { class: 'default' }, 'no files'),
      ),
      h('dt', null, 'outputs'),
      h(
        'dd',
        null,
        info.expandedOutputs.length
          ? h(
              'details',
              { class: 'pd-collapsible' },
              h('summary', null, `${info.expandedOutputs.length} cached file${info.expandedOutputs.length === 1 ? '' : 's'}`),
              h('div', { class: 'pd-files' }, ...info.expandedOutputs.map((f) => h('div', null, h('a', { title: f, onclick: () => send({ type: 'openRelative', directory: m.root, file: f }) }, f)))),
            )
          : h('span', { class: 'default' }, info.outputs.length ? 'nothing cached yet' : 'none'),
      ),
      ...(envAll.length ? [h('dt', null, 'env (hashed)'), h('dd', null, chips(envAll, ''))] : []),
      ...(info.env.passThrough.length ? [h('dt', null, 'env (pass-through)'), h('dd', null, chips(info.env.passThrough, ''))] : []),
      ...(info.logFile ? [h('dt', null, 'log file'), h('dd', null, h('a', { onclick: () => send({ type: 'openLog', path: info.logFile! }) }, icon('output'), ' ', info.logFile))] : []),
    ),
  );
}

// ------------------------------------------------------------------------------------------------
// Dependencies

function depRow(name: string, sub: string, range: string | undefined, type: string | undefined) {
  return h(
    'div',
    { class: 'pd-dep', title: `Open details for ${name}`, onclick: () => executeCommand('turboConsole.showPackageDetails', name) },
    icon('package'),
    h('span', { class: 'name' }, name),
    h('span', { class: 'path' }, sub),
    h('span', { class: 'spacer' }),
    type && type !== 'dependencies' ? h('span', { class: 'pd-type' }, type) : null,
    range ? h('code', { class: 'range' }, range) : null,
    iconBtn('type-hierarchy', 'Focus in graph', () => executeCommand('turboConsole.focusPackageInGraph', name)),
  );
}

function depsSection(m: PackageDetailsModel) {
  return h(
    'section',
    { class: 'pd-section', id: 'deps' },
    h('div', { class: 'pd-section-head' }, h('h2', null, icon('references'), 'Workspace dependencies')),
    h(
      'div',
      { class: 'pd-two' },
      h(
        'div',
        { class: 'tc-card' },
        h('div', { class: 'pd-card-title' }, icon('arrow-down'), `Depends on (${m.internalDependencies.length})`),
        m.internalDependencies.length
          ? h('div', { class: 'pd-dep-list' }, ...m.internalDependencies.map((d) => depRow(d.name, d.relativePath ?? '', d.range, d.type)))
          : h('div', { class: 'pd-empty' }, 'No workspace dependencies.'),
      ),
      h(
        'div',
        { class: 'tc-card' },
        h('div', { class: 'pd-card-title' }, icon('arrow-up'), `Used by (${m.dependents.length})`),
        m.dependents.length
          ? h('div', { class: 'pd-dep-list' }, ...m.dependents.map((d) => depRow(d.name, d.relativePath, d.range, d.type)))
          : h('div', { class: 'pd-empty' }, 'No workspace package depends on this one.'),
      ),
    ),
  );
}

const tableBody = h('tbody');

function renderExternalRows() {
  if (!model) return;
  const q = view.depFilter.trim().toLowerCase();
  const rows = model.externalDependencies.filter((d) => !q || d.name.toLowerCase().includes(q) || d.type.toLowerCase().includes(q));
  tableBody.replaceChildren(
    ...(rows.length
      ? rows.map((d: DependencyRow) =>
          h(
            'tr',
            null,
            h('td', null, h('a', { title: `Open ${d.name} on npmjs.com`, onclick: () => post({ type: 'openExternal', url: `https://www.npmjs.com/package/${d.name}` }) }, d.name)),
            h('td', null, h('code', null, d.range)),
            h('td', { class: 'pd-type' }, d.type),
          ),
        )
      : [h('tr', null, h('td', { colspan: '3', class: 'pd-empty' }, q ? 'No dependencies match the filter.' : 'No external dependencies.'))]),
  );
}

function externalSection(m: PackageDetailsModel) {
  const filter = h('input', { type: 'text', class: 'pd-filter', placeholder: 'Filter dependencies', value: view.depFilter }) as HTMLInputElement;
  filter.addEventListener('input', () => {
    view.depFilter = filter.value;
    save();
    renderExternalRows();
  });
  renderExternalRows();
  const counts = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .map((t) => [t, m.externalDependencies.filter((d) => d.type === t).length] as const)
    .filter(([, n]) => n)
    .map(([t, n]) => badge(`${n} ${t}`));
  return h(
    'section',
    { class: 'pd-section', id: 'external' },
    h('div', { class: 'pd-section-head' }, h('h2', null, icon('library'), 'External dependencies'), ...counts, h('span', { class: 'spacer' }), m.externalDependencies.length ? filter : null),
    h(
      'div',
      { class: 'tc-card', style: { padding: '4px 8px' } },
      h('table', { class: 'tc-table' }, h('thead', null, h('tr', null, h('th', null, 'Package'), h('th', null, 'Version range'), h('th', null, 'Type'))), tableBody),
    ),
  );
}

function packageTurboSection(m: PackageDetailsModel) {
  const pt = m.packageTurboJson!;
  return h(
    'section',
    { class: 'pd-section', id: 'pkg-turbo' },
    h(
      'div',
      { class: 'pd-section-head' },
      h('h2', null, icon('settings'), 'Package turbo.json'),
      h('span', { class: 'spacer' }),
      btn('Open', () => openFile(pt.path), { icon: 'go-to-file', secondary: true }),
    ),
    pt.error ? h('div', { class: 'pd-banner' }, icon('warning'), pt.error) : null,
    h(
      'div',
      { class: 'tc-card' },
      h(
        'dl',
        { class: 'pd-kv', style: { marginTop: '0' } },
        h('dt', null, 'extends'),
        h('dd', null, chips(pt.extends, 'none')),
        h('dt', null, 'tasks'),
        h(
          'dd',
          null,
          pt.tasks.length
            ? h(
                'div',
                { class: 'pd-chips' },
                ...pt.tasks.map((t) =>
                  chip(t.key, {
                    icon: 'symbol-event',
                    title: JSON.stringify(t.definition, null, 2),
                    onclick: () => openFile(pt.path, t.line),
                  }),
                ),
              )
            : h('span', { class: 'default' }, 'none'),
        ),
        ...(pt.otherKeys.length ? [h('dt', null, 'other keys'), h('dd', null, chips(pt.otherKeys, ''))] : []),
      ),
      h('p', { class: 'tc-muted', style: { marginBottom: '0' } }, 'Package configurations override the root turbo.json for this package only. Effective (merged) definitions are shown under Tasks.'),
    ),
  );
}

// ------------------------------------------------------------------------------------------------

onMessage<DetailsHostMessage>((msg) => {
  switch (msg.type) {
    case 'model': {
      const changedPackage = model && msg.model && model.name !== msg.model.name;
      model = msg.model;
      missing = msg.missing;
      // Cache info is tied to file contents; a workspace change makes it stale.
      if (cache.status === 'ok' || changedPackage) cache = { status: 'idle' };
      render();
      return;
    }
    case 'cacheLoading':
      cache = { status: 'loading' };
      render();
      return;
    case 'cacheInfo':
      cache = { status: 'ok', tasks: msg.tasks, turboVersion: msg.turboVersion, at: msg.at };
      render();
      return;
    case 'cacheError':
      cache = { status: 'error', message: msg.message };
      render();
      return;
  }
});

render();
ready();

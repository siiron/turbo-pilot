// Tasks section, expandable task cards, and turbo.json definition list for the Package Details webview.
import type { DependsOnRef, DetailsTask, PackageDetailsModel } from '../../features/details/model';
import type { DetailsWebviewMessage } from '../../features/details/protocol';
import type { GraphTask } from '../../features/graph/model';
import { executeCommand, h, icon, openFile } from '../shared/vscode';
import { type CacheState, type DetailsState, getTaskBadges, taskRef } from './state';
import { renderCacheBlock } from './taskCache';
import { badge, chip, chips, iconBtn } from './ui';

export interface TasksCallbacks {
  send: (m: DetailsWebviewMessage) => void;
  save: () => void;
  onRender: () => void;
}

const KNOWN_DEF_KEYS = new Set([
  'dependsOn',
  'inputs',
  'outputs',
  'cache',
  'persistent',
  'interactive',
  'interruptible',
  'env',
  'passThroughEnv',
  'outputLogs',
  'with',
  'description',
]);

const SCALAR_DEF_KEYS = ['persistent', 'interactive', 'interruptible', 'outputLogs'] as const;

function renderDependsOnChip(m: PackageDetailsModel, d: DependsOnRef): HTMLElement {
  if (d.kind === 'topological') {
    return chip(d.raw, {
      icon: 'arrow-up',
      title: `${d.description} (click: task graph)`,
      onclick: () => executeCommand('turboPilot.showTaskGraphForTask', taskRef(m, d.task)),
    });
  }
  if (d.kind === 'same') {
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
  }
  return chip(d.raw, {
    icon: 'package',
    title: `${d.description} (click: open package details)`,
    onclick: () => executeCommand('turboPilot.showPackageDetails', d.package),
  });
}

type DefRow = [string, Node | string, string?];

function appendOptionalDefinitionRows(rows: DefRow[], d: NonNullable<DetailsTask['definition']>): void {
  for (const key of SCALAR_DEF_KEYS) {
    if (d[key] !== undefined) rows.push([key, String(d[key])]);
  }
  if (d.env !== undefined) rows.push(['env', chips(d.env, 'none'), 'Environment variables included in the hash']);
  if (d.passThroughEnv !== undefined) rows.push(['passThroughEnv', chips(d.passThroughEnv ?? [], 'none'), 'Available to the task but not hashed']);
  if (d.with !== undefined) rows.push(['with', chips(d.with, 'none'), 'Tasks that run alongside this one']);
  if (typeof d.description === 'string') rows.push(['description', d.description]);
  for (const [k, v] of Object.entries(d)) {
    if (!KNOWN_DEF_KEYS.has(k)) rows.push([k, h('code', null, JSON.stringify(v))]);
  }
}

function renderDefinitionList(m: PackageDetailsModel, t: DetailsTask): HTMLElement {
  const d = t.definition ?? {};
  const rows: DefRow[] = [
    [
      'dependsOn',
      t.dependsOn.length ? h('div', { class: 'pd-chips' }, ...t.dependsOn.map((x) => renderDependsOnChip(m, x))) : h('span', { class: 'default' }, 'none — runs immediately'),
      'Tasks that must complete before this one',
    ],
    ['inputs', chips(d.inputs as string[] | undefined, 'default — all git-tracked files in the package'), 'Files considered for the cache hash'],
    ['outputs', chips(d.outputs as string[] | undefined, 'none — only logs are cached'), 'Files cached and restored'],
    ['cache', d.cache === undefined ? h('span', { class: 'default' }, 'true (default)') : String(d.cache)],
  ];
  appendOptionalDefinitionRows(rows, d);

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

  return h('dl', { class: 'pd-kv' }, ...rows.flatMap(([k, v, title]) => [h('dt', { title }, k), h('dd', null, v)]));
}

function renderTaskBody(m: PackageDetailsModel, t: DetailsTask, info: GraphTask | undefined, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  const body = h('div', { class: 'pd-task-body' });
  const commandValue = t.command
    ? h('pre', null, t.command)
    : h('div', { class: 'pd-empty' }, t.inTurboJson ? 'No script in package.json — turbo will skip this task for this package.' : 'No command.');
  body.append(h('div', { class: 'pd-cmd' }, h('div', { class: 'tc-muted' }, 'Command'), commandValue));

  if (t.inTurboJson) {
    body.append(renderDefinitionList(m, t));
  } else {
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
  }
  if (info) body.append(renderCacheBlock(m, info, send));
  return body;
}

function renderTaskCard(m: PackageDetailsModel, t: DetailsTask, state: DetailsState, cb: TasksCallbacks): HTMLElement {
  const info = state.cache.status === 'ok' ? state.cache.tasks[t.name] : undefined;
  const card = h('details', { class: 'pd-task', id: `task-${t.name}` }) as HTMLDetailsElement;
  card.open = !state.view.closed.includes(t.name);
  card.addEventListener('toggle', () => {
    const set = new Set(state.view.closed);
    if (card.open) set.delete(t.name);
    else set.add(t.name);
    state.view.closed = [...set];
    cb.save();
  });

  const badges = getTaskBadges(t, info).map((b) => badge(b.text, b.kind, b.title));
  const ref = taskRef(m, t.name);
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
      t.command || t.inTurboJson ? iconBtn('play', `Run ${ref}`, () => cb.send({ type: 'run', task: t.name })) : null,
      t.inTurboJson ? iconBtn('settings-gear', 'Run with options…', () => executeCommand('turboPilot.runPackageTaskWithOptions', ref)) : null,
      t.inTurboJson ? iconBtn('git-merge', 'Show task graph', () => executeCommand('turboPilot.showTaskGraphForTask', ref)) : null,
    ),
  );

  card.append(summary, renderTaskBody(m, t, info, cb.send));
  return card;
}

function renderCacheBanners(cache: CacheState): HTMLElement[] {
  if (cache.status === 'error') {
    return [h('div', { class: 'pd-banner error' }, icon('error'), h('div', null, h('b', null, 'Could not load cache info. '), cache.message))];
  }
  if (cache.status === 'ok') {
    const vals = Object.values(cache.tasks);
    const hits = vals.filter((t) => t.cacheStatus === 'HIT').length;
    return [
      h(
        'div',
        { class: 'pd-banner info' },
        icon('database'),
        h('div', null, `Cache info from turbo ${cache.turboVersion ?? ''} dry run at ${new Date(cache.at).toLocaleTimeString()}: ${hits} of ${vals.length} task(s) cached.`),
      ),
    ];
  }
  return [];
}

export function renderTasksSection(m: PackageDetailsModel, state: DetailsState, cb: TasksCallbacks): HTMLElement {
  const allClosed = m.tasks.every((t) => state.view.closed.includes(t.name));
  const toggleAll = m.tasks.length
    ? h(
        'a',
        {
          onclick: () => {
            state.view.closed = allClosed ? [] : m.tasks.map((t) => t.name);
            cb.save();
            cb.onRender();
          },
        },
        allClosed ? 'Expand all' : 'Collapse all',
      )
    : null;
  const head = h('div', { class: 'pd-section-head' }, h('h2', null, icon('checklist'), 'Tasks'), h('span', { class: 'spacer' }), toggleAll);
  const banners = renderCacheBanners(state.cache);
  const cards = m.tasks.length ? m.tasks.map((t) => renderTaskCard(m, t, state, cb)) : [h('div', { class: 'pd-empty' }, 'This package has no scripts and no turbo.json tasks.')];
  return h('section', { class: 'pd-section', id: 'tasks' }, head, ...banners, ...cards);
}

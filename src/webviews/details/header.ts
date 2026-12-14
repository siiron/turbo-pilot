// Package header and section navigation bar for the Package Details webview.
import type { PackageDetailsModel } from '../../features/details/model';
import type { DetailsWebviewMessage } from '../../features/details/protocol';
import { executeCommand, h, icon, openFile } from '../shared/vscode';
import { type CacheState, isRoot } from './state';
import { badge, btn } from './ui';

const KIND_ICON: Record<PackageDetailsModel['kind'], string> = {
  app: 'device-desktop',
  root: 'root-folder',
  package: 'package',
};

function renderCacheButton(cache: CacheState, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  if (cache.status === 'loading') return btn('Loading cache info…', () => undefined, { icon: 'loading', secondary: true, disabled: true });
  const loaded = cache.status === 'ok';
  return btn(loaded ? 'Reload cache info' : 'Load cache info', () => send({ type: 'loadCache' }), {
    icon: loaded ? 'refresh' : 'database',
    secondary: true,
    title: "Dry-run this package's tasks (turbo run --dry=json) to show hashes, cache status, inputs and outputs",
  });
}

function renderHeaderMeta(m: PackageDetailsModel, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  const pkgTurbo = m.packageTurboJson;
  return h(
    'div',
    { class: 'pd-meta' },
    h('a', { title: 'Reveal folder in Explorer', onclick: () => send({ type: 'revealFolder' }) }, icon('folder'), m.relativePath || '.'),
    h('a', { title: m.packageJsonPath, onclick: () => openFile(m.packageJsonPath) }, icon('json'), 'package.json'),
    pkgTurbo ? h('a', { title: pkgTurbo.path, onclick: () => openFile(pkgTurbo.path) }, icon('settings'), 'turbo.json') : null,
    h('span', { title: 'Package manager' }, icon('tools'), m.packageManager),
  );
}

export function renderHeader(m: PackageDetailsModel, cache: CacheState, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  const rootPkg = isRoot(m);
  return h(
    'div',
    { class: 'pd-header' },
    icon(KIND_ICON[m.kind], `pd-icon ${m.kind}`),
    h(
      'div',
      { class: 'pd-title' },
      h(
        'h1',
        null,
        rootPkg ? 'Workspace root' : m.name,
        rootPkg ? h('code', null, '//') : null,
        m.version ? badge(`v${m.version}`) : null,
        badge(m.kind),
        m.private ? badge('private', '', 'package.json "private": true') : null,
      ),
      renderHeaderMeta(m, send),
      m.description ? h('p', { class: 'pd-desc' }, m.description) : null,
    ),
    h(
      'div',
      { class: 'pd-actions' },
      !rootPkg ? btn('View in graph', () => executeCommand('turboPilot.focusPackageInGraph', m.name), { icon: 'type-hierarchy' }) : null,
      renderCacheButton(cache, send),
    ),
  );
}

function navLink(id: string, label: string, count?: number): HTMLElement {
  return h(
    'a',
    { onclick: () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }) },
    label,
    count !== undefined ? h('span', { class: 'count' }, String(count)) : null,
  );
}

export function renderNav(m: PackageDetailsModel): HTMLElement {
  return h(
    'nav',
    { class: 'pd-nav' },
    navLink('tasks', 'Tasks', m.tasks.length),
    navLink('deps', 'Workspace dependencies', m.internalDependencies.length + m.dependents.length),
    navLink('external', 'External dependencies', m.externalDependencies.length),
    m.packageTurboJson ? navLink('pkg-turbo', 'Package turbo.json') : null,
  );
}

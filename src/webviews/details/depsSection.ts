// Workspace dependencies, external dependencies, and package turbo.json sections for Package Details.
import type { DependencyRow, PackageDetailsModel } from '../../features/details/model';
import { executeCommand, h, icon, openFile, post } from '../shared/vscode';
import { countExternalDepTypes, type DetailsState, filterExternalDeps } from './state';
import { badge, btn, chip, chips, iconBtn } from './ui';

function renderDepRow(name: string, sub: string, range: string | undefined, type: string | undefined): HTMLElement {
  return h(
    'div',
    { class: 'pd-dep', title: `Open details for ${name}`, onclick: () => executeCommand('turboPilot.showPackageDetails', name) },
    icon('package'),
    h('span', { class: 'name' }, name),
    h('span', { class: 'path' }, sub),
    h('span', { class: 'spacer' }),
    type && type !== 'dependencies' ? h('span', { class: 'pd-type' }, type) : null,
    range ? h('code', { class: 'range' }, range) : null,
    iconBtn('type-hierarchy', 'Focus in graph', () => executeCommand('turboPilot.focusPackageInGraph', name)),
  );
}

export function renderDepsSection(m: PackageDetailsModel): HTMLElement {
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
          ? h('div', { class: 'pd-dep-list' }, ...m.internalDependencies.map((d) => renderDepRow(d.name, d.relativePath ?? '', d.range, d.type)))
          : h('div', { class: 'pd-empty' }, 'No workspace dependencies.'),
      ),
      h(
        'div',
        { class: 'tc-card' },
        h('div', { class: 'pd-card-title' }, icon('arrow-up'), `Used by (${m.dependents.length})`),
        m.dependents.length
          ? h('div', { class: 'pd-dep-list' }, ...m.dependents.map((d) => renderDepRow(d.name, d.relativePath, d.range, d.type)))
          : h('div', { class: 'pd-empty' }, 'No workspace package depends on this one.'),
      ),
    ),
  );
}

function renderExternalRows(tbody: HTMLElement, deps: DependencyRow[], query: string): void {
  const rows = filterExternalDeps(deps, query);
  const emptyMsg = query.trim() ? 'No dependencies match the filter.' : 'No external dependencies.';
  tbody.replaceChildren(
    ...(rows.length
      ? rows.map((d) =>
          h(
            'tr',
            null,
            h('td', null, h('a', { title: `Open ${d.name} on npmjs.com`, onclick: () => post({ type: 'openExternal', url: `https://www.npmjs.com/package/${d.name}` }) }, d.name)),
            h('td', null, h('code', null, d.range)),
            h('td', { class: 'pd-type' }, d.type),
          ),
        )
      : [h('tr', null, h('td', { colspan: '3', class: 'pd-empty' }, emptyMsg))]),
  );
}

export function renderExternalSection(m: PackageDetailsModel, state: DetailsState, save: () => void): HTMLElement {
  const tbody = h('tbody');
  const filter = h('input', { type: 'text', class: 'pd-filter', placeholder: 'Filter dependencies', value: state.view.depFilter }) as HTMLInputElement;
  filter.addEventListener('input', () => {
    state.view.depFilter = filter.value;
    save();
    renderExternalRows(tbody, m.externalDependencies, state.view.depFilter);
  });
  renderExternalRows(tbody, m.externalDependencies, state.view.depFilter);

  const counts = countExternalDepTypes(m.externalDependencies).map(([t, n]) => badge(`${n} ${t}`));
  return h(
    'section',
    { class: 'pd-section', id: 'external' },
    h('div', { class: 'pd-section-head' }, h('h2', null, icon('library'), 'External dependencies'), ...counts, h('span', { class: 'spacer' }), m.externalDependencies.length ? filter : null),
    h(
      'div',
      { class: 'tc-card', style: { padding: '4px 8px' } },
      h('table', { class: 'tc-table' }, h('thead', null, h('tr', null, h('th', null, 'Package'), h('th', null, 'Version range'), h('th', null, 'Type'))), tbody),
    ),
  );
}

export function renderPackageTurboSection(m: PackageDetailsModel): HTMLElement | null {
  const pt = m.packageTurboJson;
  if (!pt) return null;
  const tasksValue = pt.tasks.length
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
    : h('span', { class: 'default' }, 'none');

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
        h('dd', null, tasksValue),
        ...(pt.otherKeys.length ? [h('dt', null, 'other keys'), h('dd', null, chips(pt.otherKeys, ''))] : []),
      ),
      h('p', { class: 'tc-muted', style: { marginBottom: '0' } }, 'Package configurations override the root turbo.json for this package only. Effective (merged) definitions are shown under Tasks.'),
    ),
  );
}

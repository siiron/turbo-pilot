// Generator sidebar: search input, built-in workspace entry, discovered custom generators, and errors.
import type { GeneratorInfo } from '../../features/generate/types';
import { h, icon, openFile } from '../shared/vscode';
import { type GenActions, type GenUiState, generators, WORKSPACE_ID, workspaceLabel } from './state';

function matches(search: string, ...texts: Array<string | undefined>): boolean {
  const q = search.trim().toLowerCase();
  return !q || texts.some((t) => t?.toLowerCase().includes(q));
}

function listItem(s: GenUiState, actions: GenActions, id: string, ic: string, name: string, desc: string | undefined, meta: string | undefined): HTMLElement {
  const active = id === s.selected;
  return h(
    'button',
    {
      class: `gen-item${active ? ' active' : ''}`,
      title: desc ?? name,
      'aria-pressed': String(active),
      onclick: () => {
        s.selected = id;
        s.showErrors = false;
        actions.save();
        actions.render();
      },
    },
    icon(ic),
    h(
      'div',
      { class: 'gen-item-text' },
      h('div', { class: 'gen-item-name' }, name),
      desc ? h('div', { class: 'gen-item-desc' }, desc) : null,
      meta ? h('div', { class: 'gen-item-meta' }, meta) : null,
    ),
  );
}

function appendCustomGroups(list: HTMLElement, s: GenUiState, actions: GenActions, gens: GeneratorInfo[]): void {
  const groups = new Map<string, GeneratorInfo[]>();
  for (const g of gens) {
    if (!matches(s.search, g.name, g.description, g.workspace, g.configRelPath)) continue;
    groups.set(g.workspace, [...(groups.get(g.workspace) ?? []), g]);
  }
  for (const [w, items] of groups) {
    list.append(h('div', { class: 'gen-group' }, workspaceLabel(w)));
    for (const g of items) list.append(listItem(s, actions, g.id, 'symbol-event', g.name, g.description, g.configRelPath));
  }
}

function appendDiscoveryErrors(list: HTMLElement, s: GenUiState): void {
  const errors = s.state.discovery?.errors ?? [];
  if (!errors.length) return;
  list.append(h('div', { class: 'gen-group' }, 'Failed to load'));
  for (const e of errors) {
    list.append(
      h(
        'button',
        { class: 'gen-item error', title: e.message, onclick: () => e.configPath && openFile(e.configPath) },
        icon('error'),
        h('div', { class: 'gen-item-text' }, h('div', { class: 'gen-item-name' }, e.configRelPath || 'Generators'), h('div', { class: 'gen-item-desc' }, e.message.split('\n')[0])),
      ),
    );
  }
}

function appendEmptyCard(list: HTMLElement, actions: GenActions): void {
  list.append(
    h('div', { class: 'gen-group' }, 'Custom'),
    h(
      'div',
      { class: 'gen-empty-card' },
      h('p', null, 'No custom generators found.'),
      h('p', { class: 'tc-muted' }, 'Add turbo/generators/config.ts at the root or in a package to scaffold code with your own templates.'),
      h('button', { class: 'tc-btn secondary', onclick: () => actions.send({ type: 'createGenerator' }) }, icon('add'), 'Create generator config'),
    ),
  );
}

function renderList(s: GenUiState, actions: GenActions): HTMLElement {
  const list = h('div', { class: 'gen-list', id: 'gen-list', role: 'list' });
  if (matches(s.search, 'workspace', 'new package app', 'Create a new app or package')) {
    list.append(h('div', { class: 'gen-group' }, 'Built-in'), listItem(s, actions, WORKSPACE_ID, 'new-folder', 'workspace', 'Create a new app or package', 'turbo gen workspace'));
  }
  if (s.state.loading && !s.state.discovery) {
    list.append(h('div', { class: 'gen-group' }, 'Custom'), h('div', { class: 'gen-loading' }, icon('loading', 'tc-spinner'), 'Discovering generators…'));
    return list;
  }
  const gens = generators(s);
  const errors = s.state.discovery?.errors ?? [];
  appendCustomGroups(list, s, actions, gens);
  appendDiscoveryErrors(list, s);
  if (!gens.length && !errors.length && !s.state.loading) appendEmptyCard(list, actions);
  else if (gens.length && !list.querySelector('.gen-item:not(.error)') && s.search) list.append(h('div', { class: 'gen-loading' }, 'No generators match your search.'));
  if (s.state.loading && s.state.discovery) list.append(h('div', { class: 'gen-loading' }, icon('loading', 'tc-spinner'), 'Reloading…'));
  return list;
}

export function renderSidebar(s: GenUiState, actions: GenActions): HTMLElement {
  const input = h('input', {
    type: 'text',
    placeholder: 'Search generators',
    value: s.search,
    'aria-label': 'Search generators',
    oninput: (e: Event) => {
      s.search = (e.target as HTMLInputElement).value;
      document.getElementById('gen-list')?.replaceWith(renderList(s, actions));
    },
  }) as HTMLInputElement;

  return h(
    'aside',
    { class: 'gen-sidebar' },
    h(
      'div',
      { class: 'gen-sidebar-head' },
      h('div', { class: 'gen-title' }, icon('new-file'), h('span', null, 'Generate')),
      h(
        'div',
        { class: 'gen-actions' },
        h('button', { class: 'icon-btn', title: 'Create custom generator config', 'aria-label': 'Create custom generator config', onclick: () => actions.send({ type: 'createGenerator' }) }, icon('add')),
        h('button', { class: 'icon-btn', title: 'Reload generators', 'aria-label': 'Reload generators', onclick: () => actions.send({ type: 'refresh' }) }, icon('refresh')),
      ),
    ),
    h('div', { class: 'gen-search' }, icon('search'), input),
    renderList(s, actions),
  );
}

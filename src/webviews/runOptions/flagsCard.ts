// Turbo flags card: searchable collapsible sections and per-type flag controls.
import { compactFlags, type FlagSection, type FlagSpec, type FlagValue, RUN_FLAGS, SECTION_TITLES } from '../../features/taskRunner/runArgs';
import { h, icon } from '../shared/vscode';
import { flagModified, type RunOptionsActions, type RunOptionsRefs, type RunOptionsViewState } from './state';
import { card } from './ui';

type SetFlagFn = (value: FlagValue | undefined) => void;

function datalistFor(listId: string | null, suggestions?: readonly string[]): HTMLElement | null {
  return listId ? h('datalist', { id: listId }, ...(suggestions ?? []).map((s) => h('option', { value: s }))) : null;
}

function renderEnumFlag(spec: FlagSpec, id: string, value: FlagValue | undefined, onSet: SetFlagFn): HTMLElement {
  const placeholder = spec.defaultValue ? `default (${spec.defaultValue})` : spec.name === 'ui' ? 'from settings' : 'not set';
  const sel = h('select', { id }, h('option', { value: '' }, placeholder), ...(spec.choices ?? []).map((c) => h('option', { value: c, selected: value === c }, c))) as HTMLSelectElement;
  sel.addEventListener('change', () => onSet(sel.value || undefined));
  return sel;
}

function renderScalarFlag(spec: FlagSpec, id: string, value: FlagValue | undefined, onSet: SetFlagFn): HTMLElement {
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
  input.addEventListener('input', () => {
    const trimmed = input.value.trim();
    onSet(trimmed ? (spec.type === 'number' ? Number(input.value) : input.value) : undefined);
  });
  return h('div', null, input, datalistFor(listId, spec.suggestions));
}

function renderOptionalFlag(spec: FlagSpec, id: string, value: FlagValue | undefined, onSet: SetFlagFn): HTMLElement {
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
    onSet(cb.checked ? input.value.trim() || true : undefined);
  };
  cb.addEventListener('change', update);
  input.addEventListener('input', update);
  return h('div', { class: 'ro-optional' }, cb, input, datalistFor(listId, spec.suggestions));
}

function renderFlagControl(spec: FlagSpec, id: string, value: FlagValue | undefined, onSet: SetFlagFn): HTMLElement {
  if (spec.type === 'boolean') {
    const cb = h('input', { type: 'checkbox', id, checked: value === true }) as HTMLInputElement;
    cb.addEventListener('change', () => onSet(cb.checked));
    return cb;
  }
  if (spec.type === 'enum') return renderEnumFlag(spec, id, value, onSet);
  if (spec.type === 'optional') return renderOptionalFlag(spec, id, value, onSet);
  return renderScalarFlag(spec, id, value, onSet);
}

function updateModifiedCount(s: RunOptionsViewState, refs: RunOptionsRefs): void {
  const badge = refs.modifiedCount;
  if (!badge) return;
  const n = Object.keys(compactFlags(s.opts.flags)).length;
  badge.textContent = n ? `${n} modified` : 'defaults';
  badge.classList.toggle('ro-dim-badge', !n);
}

function renderFlag(spec: FlagSpec, s: RunOptionsViewState, refs: RunOptionsRefs, actions: RunOptionsActions): HTMLElement {
  const value = s.opts.flags[spec.name];
  const inactive = !!s.opts.watch && !spec.watch;
  const row = h('div', { class: `ro-flag${flagModified(s.opts, spec) ? ' modified' : ''}${inactive ? ' inactive' : ''}` });
  const id = `flag-${spec.name}`;
  const onSet: SetFlagFn = (next) => {
    if (next === undefined || next === '' || next === false) delete s.opts.flags[spec.name];
    else s.opts.flags[spec.name] = next;
    s.ui.touched = true;
    row.classList.toggle('modified', flagModified(s.opts, spec));
    updateModifiedCount(s, refs);
    actions.renderPreview();
  };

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
    h('div', { class: 'ro-flag-control' }, renderFlagControl(spec, id, value, onSet)),
  );
  return row;
}

const FLAG_SECTIONS: FlagSection[] = ['common', 'caching', 'output', 'advanced'];

export function renderFlags(s: RunOptionsViewState, refs: RunOptionsRefs, actions: RunOptionsActions): void {
  const container = refs.flags;
  if (!container) return;
  const q = s.ui.optionSearch.trim().toLowerCase();
  const blocks: HTMLElement[] = [];
  for (const section of FLAG_SECTIONS) {
    const specs = RUN_FLAGS.filter(
      (spec) =>
        spec.section === section &&
        (!q || spec.name.includes(q) || spec.description.toLowerCase().includes(q)) &&
        (!s.ui.onlyModified || flagModified(s.opts, spec)),
    );
    if (!specs.length) continue;
    const modified = specs.filter((spec) => flagModified(s.opts, spec)).length;
    const collapsed = !q && !s.ui.onlyModified && !!s.ui.collapsed[section];
    const header = h(
      'button',
      {
        class: 'ro-section-head',
        'aria-expanded': String(!collapsed),
        onclick: () => {
          s.ui.collapsed[section] = !collapsed;
          actions.saveUi();
          actions.renderFlags();
        },
      },
      icon(collapsed ? 'chevron-right' : 'chevron-down'),
      h('span', null, SECTION_TITLES[section]),
      h('span', { class: 'tc-muted' }, `${specs.length}`),
      modified ? h('span', { class: 'tc-badge' }, `${modified} set`) : null,
    );
    blocks.push(h('div', { class: 'ro-section' }, header, collapsed ? null : h('div', { class: 'ro-flag-rows' }, ...specs.map((spec) => renderFlag(spec, s, refs, actions)))));
  }
  container.replaceChildren(...(blocks.length ? blocks : [h('div', { class: 'tc-empty ro-pad' }, s.ui.onlyModified ? 'No flags modified yet.' : 'No flags match your search.')]));
  updateModifiedCount(s, refs);
}

export function renderOptionsCard(s: RunOptionsViewState, refs: RunOptionsRefs, actions: RunOptionsActions): HTMLElement {
  const search = h('input', { type: 'search', placeholder: 'Search flags…', value: s.ui.optionSearch, spellcheck: 'false', class: 'ro-flag-search' }) as HTMLInputElement;
  search.addEventListener('input', () => {
    s.ui.optionSearch = search.value;
    actions.renderFlags();
  });
  const only = h('input', { type: 'checkbox', checked: s.ui.onlyModified }) as HTMLInputElement;
  only.addEventListener('change', () => {
    s.ui.onlyModified = only.checked;
    actions.saveUi();
    actions.renderFlags();
  });
  const reset = h(
    'button',
    {
      class: 'tc-btn secondary ro-small',
      title: 'Clear all flags',
      onclick: () => {
        s.opts.flags = {};
        s.ui.touched = true;
        actions.renderFlags();
        actions.renderPreview();
      },
    },
    icon('discard'),
    'Reset',
  );
  refs.modifiedCount = h('span', { class: 'tc-badge' });
  refs.flags = h('div', { class: 'ro-flags' });
  return card('Flags', 'settings', [h('div', { class: 'ro-flag-toolbar' }, search, h('label', { class: 'ro-check' }, only, 'Show only modified'), reset), refs.flags], refs.modifiedCount);
}

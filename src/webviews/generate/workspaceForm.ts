// Built-in `turbo gen workspace` form and footer.
import { buildWorkspaceArgs, displayCommand } from '../../features/generate/genArgs';
import type { WorkspaceGenOptions } from '../../features/generate/types';
import { h, icon } from '../shared/vscode';
import { type GenActions, type GenUiState, workspaceErrors, wsDestinationDefault } from './state';
import { fillFooterContent, formHeader } from './ui';

type FieldErrors = Record<string, string | undefined>;
type UpdateFn = (rerender?: boolean) => void;

function wsField(err: FieldErrors, key: string, label: string, control: HTMLElement, hint?: string | Node, required = false): HTMLElement {
  const errorMsg = err[key];
  return h(
    'div',
    { class: `tc-field gen-field${errorMsg ? ' invalid' : ''}`, 'data-field': key },
    h('label', null, label, required ? h('span', { class: 'req', title: 'Required' }, '*') : null),
    control,
    hint ? h('div', { class: 'hint' }, hint) : null,
    errorMsg ? h('div', { class: 'gen-error' }, icon('error'), errorMsg) : null,
  );
}

function wsRadios(name: string, options: Array<[string, string, string?]>, value: string, onChange: (v: string) => void): HTMLElement {
  return h(
    'div',
    { class: 'gen-radios', role: 'radiogroup' },
    ...options.map(([v, label, desc]) =>
      h(
        'label',
        { class: 'gen-check', title: desc ?? '' },
        h('input', { type: 'radio', name, checked: value === v, onchange: () => onChange(v) }),
        label,
        desc ? h('span', { class: 'tc-muted' }, ` — ${desc}`) : null,
      ),
    ),
  );
}

function renderCopySourceFields(s: GenUiState, err: FieldErrors, update: UpdateFn): HTMLElement[] {
  const { ws, state } = s;
  if (ws.method !== 'copy') return [];
  const isUrl = !!ws.copySource && !state.packages.some((p) => p.name === ws.copySource);
  const sel = h('select', {
    onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      ws.copySource = v === '__url__' ? 'https://github.com/' : v;
      update(true);
    },
  }) as HTMLSelectElement;
  sel.append(h('option', { value: '', disabled: true, selected: !ws.copySource }, 'Select a source…'));
  const sorted = [...state.packages].sort((x, y) => (x.kind === ws.type ? 0 : 1) - (y.kind === ws.type ? 0 : 1) || x.name.localeCompare(y.name));
  for (const p of sorted) {
    const o = h('option', { value: p.name }, `${p.name}  (${p.relativePath})`) as HTMLOptionElement;
    o.selected = p.name === ws.copySource;
    sel.append(o);
  }
  const urlOpt = h('option', { value: '__url__' }, 'GitHub URL / example…') as HTMLOptionElement;
  urlOpt.selected = isUrl;
  sel.append(urlOpt);

  const fields = [wsField(err, 'copySource', 'Copy from', sel, undefined, true)];
  if (!isUrl) return fields;
  fields.push(
    wsField(
      err,
      'copySource',
      'GitHub URL',
      h('input', {
        type: 'text',
        value: ws.copySource ?? '',
        placeholder: 'https://github.com/vercel/turborepo/tree/main/examples/basic/apps/web',
        spellcheck: 'false',
        oninput: (e: Event) => {
          ws.copySource = (e.target as HTMLInputElement).value;
          update();
        },
      }),
      'Any branch and/or sub directory of a GitHub repository.',
    ),
    wsField(
      err,
      'examplePath',
      'Example path (optional)',
      h('input', {
        type: 'text',
        value: ws.examplePath ?? '',
        placeholder: 'foo/bar',
        spellcheck: 'false',
        oninput: (e: Event) => {
          ws.examplePath = (e.target as HTMLInputElement).value;
          update();
        },
      }),
      'Only needed when the branch name contains a slash.',
    ),
  );
  return fields;
}

function renderDestinationField(s: GenUiState, err: FieldErrors, destInput: HTMLInputElement): HTMLElement {
  const { ws, state } = s;
  const suggestions = h('datalist', { id: 'gen-dest-suggestions' });
  for (const g of state.workspaceGlobs.filter((x) => !x.startsWith('!'))) {
    const dir = g.replace(/\/?\*.*$/, '');
    if (dir) suggestions.append(h('option', { value: `${dir}/${ws.name.replace(/^@[^/]+\//, '') || 'my-package'}` }));
  }
  const hint = err.destinationWarn
    ? h('span', { class: 'gen-warn' }, icon('warning'), err.destinationWarn)
    : state.folder !== undefined
      ? `Relative to the repository root. Prefilled from the Explorer folder "${state.folder || '.'}".`
      : `Relative to the repository root. Must match a workspace glob (${state.workspaceGlobs.join(', ') || 'none found'}).`;
  return wsField(err, 'destination', 'Destination', h('div', null, destInput, suggestions), hint);
}

function renderDependenciesField(s: GenUiState, update: UpdateFn): HTMLElement {
  const { ws, state } = s;
  const deps = new Set(ws.dependencies ?? []);
  const depFilter = { q: '' };
  const depList = h('div', { class: 'gen-checklist gen-deps' });
  const depCount = h('span', { class: 'tc-muted' }, deps.size ? `${deps.size} selected` : '');

  const renderDeps = () => {
    depList.replaceChildren();
    const items = state.packages.filter((p) => !depFilter.q || p.name.toLowerCase().includes(depFilter.q));
    for (const p of items) {
      depList.append(
        h(
          'label',
          { class: 'gen-check' },
          h('input', {
            type: 'checkbox',
            checked: deps.has(p.name),
            onchange: (e: Event) => {
              if ((e.target as HTMLInputElement).checked) deps.add(p.name);
              else deps.delete(p.name);
              ws.dependencies = [...deps];
              depCount.textContent = deps.size ? `${deps.size} selected` : '';
              update();
            },
          }),
          p.name,
          h('span', { class: 'tc-muted' }, ` ${p.relativePath}`),
        ),
      );
    }
    if (!items.length) depList.append(h('span', { class: 'tc-muted' }, state.packages.length ? 'No packages match.' : 'No workspace packages.'));
  };
  renderDeps();

  const depType = h(
    'select',
    {
      onchange: (e: Event) => {
        ws.dependencyType = (e.target as HTMLSelectElement).value as WorkspaceGenOptions['dependencyType'];
        update();
      },
    },
    ...(['dependencies', 'devDependencies', 'peerDependencies'] as const).map((t) => {
      const o = h('option', { value: t }, t) as HTMLOptionElement;
      o.selected = (ws.dependencyType ?? 'dependencies') === t;
      return o;
    }),
  );

  return h(
    'div',
    { class: 'tc-field gen-field' },
    h('label', null, 'Workspace dependencies ', depCount),
    h(
      'div',
      { class: 'gen-dep-head' },
      h('input', {
        type: 'text',
        placeholder: 'Filter packages',
        oninput: (e: Event) => {
          depFilter.q = (e.target as HTMLInputElement).value.toLowerCase();
          renderDeps();
        },
      }),
      depType,
    ),
    depList,
    h('div', { class: 'hint' }, 'turbo asks "Add workspace dependencies?" in the terminal — answer No; Turbo Pilot adds the packages selected here once the workspace is created.'),
  );
}

function renderAdvancedSection(s: GenUiState, update: UpdateFn): HTMLElement {
  return h(
    'details',
    { class: 'gen-advanced' },
    h('summary', null, 'Advanced'),
    h(
      'label',
      { class: 'gen-check' },
      h('input', {
        type: 'checkbox',
        checked: !!s.ws.showAllDependencies,
        onchange: (e: Event) => {
          s.ws.showAllDependencies = (e.target as HTMLInputElement).checked;
          update();
        },
      }),
      "Show all dependencies in turbo's own dependency prompt (--show-all-dependencies)",
    ),
  );
}

function fillWorkspaceFooter(footer: HTMLElement, s: GenUiState, actions: GenActions): void {
  const running = s.status?.kind === 'running';
  fillFooterContent(footer, {
    cmd: displayCommand(buildWorkspaceArgs(s.ws)),
    onCopy: (text) => actions.send({ type: 'copyCommand', text }),
    hint: 'Runs in the terminal; turbo asks about workspace dependencies interactively.',
    status: s.status,
    root: s.state.root,
    buttons: [
      h(
        'button',
        {
          class: 'tc-btn',
          disabled: running,
          onclick: () => {
            const e = workspaceErrors(s.ws, s.state);
            if (e.name || e.copySource || e.destination) {
              s.showErrors = true;
              actions.rerenderMain();
              return;
            }
            actions.send({ type: 'generateWorkspace', options: { ...s.ws, name: s.ws.name.trim(), destination: s.ws.destination?.trim() } });
          },
        },
        icon('play'),
        'Generate',
      ),
    ],
  });
}

export function updateWorkspaceFooter(s: GenUiState, actions: GenActions): void {
  const footer = document.getElementById('gen-footer');
  if (footer) fillWorkspaceFooter(footer, s, actions);
  if (!s.showErrors) return;
  const err = workspaceErrors(s.ws, s.state);
  document.querySelectorAll<HTMLElement>('[data-field]').forEach((f) => {
    const key = f.dataset.field;
    if (!key) return;
    const msg = err[key];
    f.classList.toggle('invalid', !!msg);
    f.querySelector('.gen-error')?.remove();
    if (msg) f.append(h('div', { class: 'gen-error' }, icon('error'), msg));
  });
}

export function renderWorkspaceForm(s: GenUiState, actions: GenActions): HTMLElement {
  const { ws } = s;
  if (!s.destinationTouched) ws.destination = wsDestinationDefault(s);
  const err = s.showErrors ? workspaceErrors(ws, s.state) : {};
  const wrap = h('div', { class: 'gen-form' });
  wrap.append(
    formHeader('New app or package', 'Create a new workspace in this monorepo — empty, or copied from an existing package or a GitHub example.', [h('span', { class: 'tc-badge' }, 'built-in')]),
  );

  const update: UpdateFn = (rerender = false) => {
    actions.save();
    if (rerender) actions.rerenderMain();
    else updateWorkspaceFooter(s, actions);
  };

  const destInput = h('input', {
    type: 'text',
    value: ws.destination ?? '',
    spellcheck: 'false',
    list: 'gen-dest-suggestions',
    oninput: (e: Event) => {
      ws.destination = (e.target as HTMLInputElement).value;
      s.destinationTouched = true;
      update();
    },
  }) as HTMLInputElement;

  wrap.append(
    wsField(
      err,
      'name',
      'Name',
      h('input', {
        type: 'text',
        value: ws.name,
        placeholder: ws.type === 'app' ? 'my-app' : '@repo/my-package',
        spellcheck: 'false',
        oninput: (e: Event) => {
          ws.name = (e.target as HTMLInputElement).value;
          if (!s.destinationTouched) {
            ws.destination = wsDestinationDefault(s);
            destInput.value = ws.destination;
          }
          update();
        },
      }),
      'The package.json "name" of the new workspace.',
      true,
    ),
    wsField(
      err,
      'type',
      'Type',
      wsRadios('ws-type', [['package', 'Package'], ['app', 'App']], ws.type, (v) => {
        ws.type = v as 'app' | 'package';
        update(true);
      }),
    ),
    wsField(
      err,
      'method',
      'Start from',
      wsRadios(
        'ws-method',
        [
          ['empty', 'Empty workspace', 'a minimal package.json + README'],
          ['copy', 'Copy existing', 'a workspace package or a GitHub example'],
        ],
        ws.method,
        (v) => {
          ws.method = v as 'empty' | 'copy';
          update(true);
        },
      ),
    ),
    ...renderCopySourceFields(s, err, update),
    renderDestinationField(s, err, destInput),
    renderDependenciesField(s, update),
    renderAdvancedSection(s, update),
  );

  const footer = h('footer', { class: 'gen-footer', id: 'gen-footer' });
  fillWorkspaceFooter(footer, s, actions);
  wrap.append(footer);
  return wrap;
}

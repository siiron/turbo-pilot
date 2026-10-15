import { h, icon, initialState, onMessage, openFile, post, ready, vscode } from '../shared/vscode';
import './style.css';
import {
  Answer,
  buildCustomArgs,
  buildWorkspaceArgs,
  displayCommand,
  initialAnswer,
  isGitHubUrl,
  isRequired,
  isSupported,
  matchesWorkspaceGlobs,
  selectableChoices,
  suggestDestination,
  validatePackageName,
} from '../../features/generate/genArgs';
import type {
  GenerateState,
  GeneratorInfo,
  HostMessage,
  PromptInfo,
  WebviewMessage,
  WorkspaceGenOptions,
} from '../../features/generate/types';

const WORKSPACE_ID = 'workspace';

interface Persisted {
  selected?: string;
  onlyRequired?: boolean;
  answers?: Record<string, Record<string, Answer>>;
  workspace?: Partial<WorkspaceGenOptions>;
}

const persisted: Persisted = vscode.getState<Persisted>() ?? {};
let state: GenerateState = initialState<GenerateState>() ?? { loading: true, packages: [], workspaceGlobs: [] };
let selected: string | undefined = state.select || persisted.selected;
let appliedSelect = state.select;
let onlyRequired = !!persisted.onlyRequired;
let search = '';
const answers: Record<string, Record<string, Answer>> = persisted.answers ?? {};
let ws: WorkspaceGenOptions = {
  name: '',
  type: 'package',
  method: 'empty',
  dependencies: [],
  dependencyType: 'dependencies',
  ...(persisted.workspace ?? {}),
};
let destinationTouched = false;

/** Infer app/package from the Explorer folder (apps/… → app). */
function inferTypeFromFolder(folder: string | undefined) {
  if (!folder) return;
  if (/^apps?(\/|$)/.test(folder)) ws.type = 'app';
  else if (/^(packages|libs?)(\/|$)/.test(folder)) ws.type = 'package';
}
inferTypeFromFolder(state.folder);
let showErrors = false;
let status: { kind: 'running' | 'ok' | 'error'; label: string; files?: string[] } | undefined;

const send = (m: WebviewMessage) => post(m);
const save = () => vscode.setState<Persisted>({ selected, onlyRequired, answers, workspace: { ...ws, name: '', destination: '' } });

// ---------------------------------------------------------------------------------------------- data

function generators(): GeneratorInfo[] {
  return state.discovery?.generators ?? [];
}

function current(): GeneratorInfo | undefined {
  return generators().find((g) => g.id === selected);
}

function workspaceLabel(w: string) {
  return w === 'root' ? 'Repository root' : w;
}

const PATH_PROMPT = /(^|[^a-z])(path|dir|directory|dest|destination|folder|location|target)([^a-z]|$)/i;

function relativeTo(from: string, to: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(from);
  const t = norm(to);
  if (!f) return t;
  if (t === f) return '.';
  return t.startsWith(f + '/') ? t.slice(f.length + 1) : t;
}

function answersFor(g: GeneratorInfo): Record<string, Answer> {
  if (!answers[g.id]) {
    const a: Record<string, Answer> = {};
    const root = (state.root ?? '').replace(/\\/g, '/');
    const base = relativeTo(root, g.destBasePath.replace(/\\/g, '/'));
    for (const p of g.prompts) {
      a[p.name] = initialAnswer(p);
      const isText = (p.type || 'input') === 'input';
      if (isText && state.folder !== undefined && PATH_PROMPT.test(p.name) && !a[p.name]) {
        a[p.name] = base === '.' ? state.folder : relativeTo(base, state.folder);
      }
    }
    answers[g.id] = a;
  }
  return answers[g.id];
}

function pickDefaultSelection() {
  const gens = generators();
  if (selected && (selected === WORKSPACE_ID || gens.some((g) => g.id === selected))) return;
  if (state.loading && selected) return;
  const fromFolder = state.folderPackage ? gens.find((g) => g.workspace === state.folderPackage) : undefined;
  selected = fromFolder?.id ?? gens[0]?.id ?? WORKSPACE_ID;
}

// ---------------------------------------------------------------------------------------------- render

const root = document.getElementById('root')!;

function render() {
  root.replaceChildren();
  if (state.noWorkspace) {
    root.append(
      h('div', { class: 'tc-empty' }, icon('warning'), h('p', null, 'No Turborepo workspace found (no root turbo.json).'), h('button', { class: 'tc-btn', onclick: () => send({ type: 'refresh' }) }, icon('refresh'), 'Retry')),
    );
    return;
  }
  pickDefaultSelection();
  root.append(h('div', { class: 'gen-layout' }, renderSidebar(), h('main', { class: 'gen-main', id: 'gen-main' }, renderMain())));
}

function renderSidebar(): HTMLElement {
  const input = h('input', {
    type: 'text',
    placeholder: 'Search generators',
    value: search,
    'aria-label': 'Search generators',
    oninput: (e: Event) => {
      search = (e.target as HTMLInputElement).value;
      document.getElementById('gen-list')!.replaceWith(renderList());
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
        h('button', { class: 'icon-btn', title: 'Create custom generator config', 'aria-label': 'Create custom generator config', onclick: () => send({ type: 'createGenerator' }) }, icon('add')),
        h('button', { class: 'icon-btn', title: 'Reload generators', 'aria-label': 'Reload generators', onclick: () => send({ type: 'refresh' }) }, icon('refresh')),
      ),
    ),
    h('div', { class: 'gen-search' }, icon('search'), input),
    renderList(),
  );
}

function matches(...texts: Array<string | undefined>) {
  const q = search.trim().toLowerCase();
  return !q || texts.some((t) => t?.toLowerCase().includes(q));
}

function listItem(id: string, ic: string, name: string, desc: string | undefined, meta: string | undefined): HTMLElement {
  const active = id === selected;
  return h(
    'button',
    {
      class: `gen-item${active ? ' active' : ''}`,
      title: desc ?? name,
      'aria-pressed': String(active),
      onclick: () => {
        selected = id;
        showErrors = false;
        save();
        render();
      },
    },
    icon(ic),
    h('div', { class: 'gen-item-text' }, h('div', { class: 'gen-item-name' }, name), desc ? h('div', { class: 'gen-item-desc' }, desc) : null, meta ? h('div', { class: 'gen-item-meta' }, meta) : null),
  );
}

function renderList(): HTMLElement {
  const list = h('div', { class: 'gen-list', id: 'gen-list', role: 'list' });
  if (matches('workspace', 'new package app', 'Create a new app or package')) {
    list.append(h('div', { class: 'gen-group' }, 'Built-in'), listItem(WORKSPACE_ID, 'new-folder', 'workspace', 'Create a new app or package', 'turbo gen workspace'));
  }
  if (state.loading && !state.discovery) {
    list.append(h('div', { class: 'gen-group' }, 'Custom'), h('div', { class: 'gen-loading' }, icon('loading', 'tc-spinner'), 'Discovering generators…'));
    return list;
  }
  const gens = generators();
  const groups = new Map<string, GeneratorInfo[]>();
  for (const g of gens) {
    if (!matches(g.name, g.description, g.workspace, g.configRelPath)) continue;
    groups.set(g.workspace, [...(groups.get(g.workspace) ?? []), g]);
  }
  for (const [w, items] of groups) {
    list.append(h('div', { class: 'gen-group' }, workspaceLabel(w)));
    for (const g of items) list.append(listItem(g.id, 'symbol-event', g.name, g.description, g.configRelPath));
  }
  const errors = state.discovery?.errors ?? [];
  if (errors.length) {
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
  if (!gens.length && !errors.length && !state.loading) {
    list.append(
      h('div', { class: 'gen-group' }, 'Custom'),
      h(
        'div',
        { class: 'gen-empty-card' },
        h('p', null, 'No custom generators found.'),
        h('p', { class: 'tc-muted' }, 'Add turbo/generators/config.ts at the root or in a package to scaffold code with your own templates.'),
        h('button', { class: 'tc-btn secondary', onclick: () => send({ type: 'createGenerator' }) }, icon('add'), 'Create generator config'),
      ),
    );
  } else if (gens.length && !list.querySelector('.gen-item:not(.error)') && search) {
    list.append(h('div', { class: 'gen-loading' }, 'No generators match your search.'));
  }
  if (state.loading && state.discovery) list.append(h('div', { class: 'gen-loading' }, icon('loading', 'tc-spinner'), 'Reloading…'));
  return list;
}

function renderMain(): HTMLElement {
  if (selected === WORKSPACE_ID) return renderWorkspaceForm();
  const g = current();
  if (!g) {
    return h('div', { class: 'tc-empty' }, state.loading ? h('span', null, icon('loading', 'tc-spinner'), ' Loading generators…') : 'Select a generator.');
  }
  return renderCustomForm(g);
}

function header(title: string, desc: string | undefined, badges: HTMLElement[], source?: { label: string; path: string }): HTMLElement {
  return h(
    'header',
    { class: 'gen-header' },
    h('div', { class: 'gen-header-row' }, h('h1', null, title), ...badges),
    desc ? h('p', { class: 'gen-desc' }, desc) : null,
    source ? h('a', { class: 'gen-source', title: source.path, onclick: () => openFile(source.path) }, icon('go-to-file'), source.label) : null,
  );
}

function notice(kind: 'info' | 'warning' | 'error', ...children: Array<Node | string>): HTMLElement {
  return h('div', { class: `gen-notice ${kind}` }, icon(kind === 'info' ? 'info' : kind), h('div', null, ...children));
}

// ---------------------------------------------------------------------------------------------- custom generators

function renderCustomForm(g: GeneratorInfo): HTMLElement {
  const a = answersFor(g);
  const visible = g.prompts.filter((p) => !p.hidden);
  const requiredCount = visible.filter(isRequired).length;
  const wrap = h('div', { class: 'gen-form' });
  wrap.append(
    header(g.name, g.description, [h('span', { class: 'tc-badge' }, workspaceLabel(g.workspace))], { label: g.configRelPath, path: g.configPath }),
  );
  if (g.ambiguous) {
    wrap.append(notice('warning', `Another generator is also named "${g.name}" and turbo can't qualify generators of scoped packages. turbo may ask which one to run.`));
  }
  if (g.dynamicPrompts) {
    wrap.append(notice('info', 'This generator computes its prompts at runtime, so it runs interactively in the terminal.'));
  } else if (!visible.length) {
    wrap.append(notice('info', 'This generator has no prompts.'));
  } else {
    wrap.append(
      h(
        'div',
        { class: 'gen-toolbar' },
        h('label', { class: 'gen-check' }, h('input', {
          type: 'checkbox',
          checked: onlyRequired,
          onchange: (e: Event) => {
            onlyRequired = (e.target as HTMLInputElement).checked;
            save();
            rerenderMain();
          },
        }), 'Show only required'),
        h('span', { class: 'tc-muted' }, `${visible.length} option${visible.length === 1 ? '' : 's'}${requiredCount ? ` · ${requiredCount} required` : ''}`),
      ),
    );
    const fields = h('div', { class: 'gen-fields' });
    for (const p of visible) {
      if (onlyRequired && !isRequired(p)) continue;
      fields.append(renderPrompt(g, p, a));
    }
    if (!fields.childElementCount) fields.append(h('p', { class: 'tc-muted' }, 'No required options. Uncheck "Show only required" to see all options.'));
    wrap.append(fields);
  }
  wrap.append(renderFooter(g));
  return wrap;
}

function promptNote(p: PromptInfo): string | undefined {
  if (p.conditional) return 'Asked in the terminal when its condition applies (conditional prompt).';
  if (!isSupported(p)) return `"${p.type}" prompts are answered in the terminal.`;
  if (p.dynamicChoices) return 'Choices depend on earlier answers — answered in the terminal.';
  return undefined;
}

function fieldShell(p: PromptInfo, control: HTMLElement | null, opts: { error?: string; inlineLabel?: boolean } = {}): HTMLElement {
  const required = isRequired(p);
  const id = `f-${p.name}`;
  const label = opts.inlineLabel
    ? null
    : h('label', { for: id }, p.message, required ? h('span', { class: 'req', title: 'Required' }, '*') : null);
  return h(
    'div',
    { class: `tc-field gen-field${opts.error ? ' invalid' : ''}`, 'data-prompt': p.name },
    label,
    control,
    h('div', { class: 'hint' }, h('code', null, p.name), ` · ${p.type || 'input'}`, p.hasValidate ? ' · validated' : '', p.hasFilter ? ' · filtered' : ''),
    opts.error ? h('div', { class: 'gen-error' }, icon('error'), opts.error) : null,
  );
}

function fieldError(p: PromptInfo, value: Answer): string | undefined {
  if (!showErrors || promptNote(p)) return undefined;
  if (isRequired(p) && (value === undefined || value === '' || (typeof value === 'string' && !value.trim()))) return 'This value is required.';
  return undefined;
}

function renderPrompt(g: GeneratorInfo, p: PromptInfo, a: Record<string, Answer>): HTMLElement {
  const id = `f-${p.name}`;
  const note = promptNote(p);
  if (note) {
    return fieldShell(p, h('div', { class: 'gen-terminal-note' }, icon('terminal'), note));
  }
  const set = (v: Answer) => {
    a[p.name] = v;
    save();
    updateFooter(g);
    const field = document.querySelector(`[data-prompt="${CSS.escape(p.name)}"]`);
    if (field && showErrors) {
      const err = fieldError(p, v);
      field.classList.toggle('invalid', !!err);
      field.querySelector('.gen-error')?.remove();
      if (err) field.append(h('div', { class: 'gen-error' }, icon('error'), err));
    }
  };
  const type = p.type || 'input';
  const value = a[p.name];
  const error = fieldError(p, value);
  switch (type) {
    case 'confirm':
      return fieldShell(
        p,
        h('label', { class: 'gen-check' }, h('input', { id, type: 'checkbox', checked: !!value, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), p.message),
        { inlineLabel: true },
      );
    case 'list':
    case 'rawlist':
    case 'expand': {
      const choices = p.choices ?? [];
      const selectable = selectableChoices(p);
      if (selectable.length <= 4 && choices.every((c) => !c.separator)) {
        const group = h('div', { class: 'gen-radios', role: 'radiogroup', id });
        for (const c of selectable) {
          group.append(
            h('label', { class: 'gen-check' }, h('input', { type: 'radio', name: id, checked: value === c.index, onchange: () => set(c.index) }), c.name || String(c.value)),
          );
        }
        return fieldShell(p, group, { error });
      }
      const select = h('select', { id, onchange: (e: Event) => set(Number((e.target as HTMLSelectElement).value)) }) as HTMLSelectElement;
      let group: HTMLElement | undefined;
      for (const c of choices) {
        if (c.separator) {
          group = h('optgroup', { label: c.name || '──────' });
          select.append(group);
          continue;
        }
        const opt = h('option', { value: String(c.index), disabled: !!c.disabled }, c.name || String(c.value)) as HTMLOptionElement;
        opt.selected = value === c.index;
        (group ?? select).append(opt);
      }
      return fieldShell(p, select, { error });
    }
    case 'checkbox': {
      const sel = new Set(Array.isArray(value) ? value : []);
      const box = h('div', { class: 'gen-checklist', id });
      for (const c of p.choices ?? []) {
        if (c.separator) {
          box.append(h('div', { class: 'gen-sep' }, c.name));
          continue;
        }
        box.append(
          h(
            'label',
            { class: `gen-check${c.disabled ? ' disabled' : ''}` },
            h('input', {
              type: 'checkbox',
              disabled: !!c.disabled,
              checked: sel.has(c.index),
              onchange: (e: Event) => {
                if ((e.target as HTMLInputElement).checked) sel.add(c.index);
                else sel.delete(c.index);
                set([...sel].sort((x, y) => x - y));
              },
            }),
            c.name || String(c.value),
          ),
        );
      }
      if (!(p.choices ?? []).length) box.append(h('span', { class: 'tc-muted' }, 'No choices'));
      return fieldShell(p, box, { error });
    }
    case 'editor':
      return fieldShell(p, h('textarea', { id, rows: 6, value: String(value ?? ''), oninput: (e: Event) => set((e.target as HTMLTextAreaElement).value) }), { error });
    case 'number':
      return fieldShell(
        p,
        h('input', {
          id,
          type: 'number',
          value: value === undefined ? '' : String(value),
          oninput: (e: Event) => {
            const v = (e.target as HTMLInputElement).value;
            set(v === '' ? undefined : Number(v));
          },
        }),
        { error },
      );
    default:
      return fieldShell(
        p,
        h('input', {
          id,
          type: type === 'password' ? 'password' : 'text',
          value: String(value ?? ''),
          placeholder: p.dynamicDefault ? '(default computed at runtime)' : '',
          spellcheck: 'false',
          oninput: (e: Event) => set((e.target as HTMLInputElement).value),
        }),
        { error },
      );
  }
}

function renderFooter(g: GeneratorInfo | undefined): HTMLElement {
  const footer = h('footer', { class: 'gen-footer', id: 'gen-footer' });
  fillFooter(footer, g);
  return footer;
}

function updateFooter(g: GeneratorInfo | undefined) {
  const footer = document.getElementById('gen-footer');
  if (footer) fillFooter(footer, g);
}

function commandBox(cmd: string): HTMLElement {
  return h(
    'div',
    { class: 'gen-command' },
    h('code', { title: cmd }, cmd),
    h('button', { class: 'icon-btn', title: 'Copy command', 'aria-label': 'Copy command', onclick: () => send({ type: 'copyCommand', text: cmd }) }, icon('copy')),
  );
}

function statusLine(): HTMLElement | null {
  if (!status) return null;
  if (status.kind === 'running') return h('div', { class: 'gen-status running' }, icon('loading', 'tc-spinner'), `Running ${status.label} in the terminal…`);
  const ok = status.kind === 'ok';
  const files = status.files ?? [];
  return h(
    'div',
    { class: `gen-status ${ok ? 'ok' : 'error'}` },
    h('div', null, icon(ok ? 'pass' : 'error'), ok ? `${status.label} finished${files.length ? ` — ${files.length} file${files.length === 1 ? '' : 's'} created` : ''}.` : `${status.label} failed or was stopped. Check the terminal output.`),
    files.length
      ? h(
          'ul',
          { class: 'gen-files' },
          ...files.slice(0, 20).map((f) => h('li', null, h('a', { onclick: () => openFile(joinRoot(f)) }, icon('file'), f))),
          files.length > 20 ? h('li', { class: 'tc-muted' }, `… and ${files.length - 20} more`) : null,
        )
      : null,
  );
}

function joinRoot(rel: string) {
  const r = state.root ?? '';
  const sep = r.includes('\\') ? '\\' : '/';
  return r + sep + rel.split('/').join(sep);
}

function fillFooter(footer: HTMLElement, g: GeneratorInfo | undefined) {
  footer.replaceChildren();
  if (!g) return;
  const a = answersFor(g);
  const enc = buildCustomArgs(g, a);
  const asked = enc.interactive;
  footer.append(h('div', { class: 'gen-footer-label' }, 'Command'), commandBox(displayCommand(enc.args)));
  if (!g.dynamicPrompts && asked.length) {
    footer.append(
      h(
        'div',
        { class: 'gen-footer-hint' },
        icon('terminal'),
        `Answered in the terminal: ${asked.map((i) => i.name).join(', ')}`,
      ),
    );
  }
  const running = status?.kind === 'running';
  footer.append(
    h(
      'div',
      { class: 'gen-buttons' },
      h(
        'button',
        {
          class: 'tc-btn secondary',
          title: 'Run `turbo gen` and answer every prompt in the terminal',
          disabled: running,
          onclick: () => send({ type: 'generate', generatorId: g.id, answers: a, interactive: true }),
        },
        icon('terminal'),
        'Run interactively',
      ),
      h(
        'button',
        {
          class: 'tc-btn',
          disabled: running,
          onclick: () => {
            const missing = g.dynamicPrompts ? [] : g.prompts.filter((p) => !p.hidden && !promptNote(p) && isRequired(p) && (a[p.name] === undefined || String(a[p.name]).trim() === ''));
            if (missing.length) {
              showErrors = true;
              rerenderMain();
              document.querySelector<HTMLElement>(`[data-prompt="${CSS.escape(missing[0].name)}"] input, [data-prompt="${CSS.escape(missing[0].name)}"] textarea`)?.focus();
              return;
            }
            send({ type: 'generate', generatorId: g.id, answers: a });
          },
        },
        icon('play'),
        'Generate',
      ),
    ),
  );
  const st = statusLine();
  if (st) footer.append(st);
}

// ---------------------------------------------------------------------------------------------- workspace generator

function wsDestinationDefault() {
  return suggestDestination(state.workspaceGlobs, ws.type, ws.name, state.folder);
}

function wsErrors(): Record<string, string | undefined> {
  const e: Record<string, string | undefined> = {};
  e.name = validatePackageName(ws.name);
  if (ws.name.trim() && state.packages.some((p) => p.name === ws.name.trim())) e.name = `A package named "${ws.name.trim()}" already exists`;
  if (ws.method === 'copy' && !ws.copySource?.trim()) e.copySource = 'Choose a package to copy or enter a GitHub URL';
  if (ws.method === 'copy' && ws.copySource && ws.copySource.includes('://') && !isGitHubUrl(ws.copySource)) e.copySource = 'Only GitHub URLs are supported';
  const dest = (ws.destination ?? '').trim();
  if (dest && state.workspaceGlobs.length && !matchesWorkspaceGlobs(dest, state.workspaceGlobs)) {
    e.destinationWarn = `Not matched by the workspace globs (${state.workspaceGlobs.join(', ')}); turbo will reject it.`;
  }
  if (dest && state.packages.some((p) => p.relativePath === dest.replace(/\\/g, '/').replace(/\/+$/, ''))) e.destination = 'A package already exists at this location';
  return e;
}

function renderWorkspaceForm(): HTMLElement {
  if (!destinationTouched) ws.destination = wsDestinationDefault();
  const err = showErrors ? wsErrors() : {};
  const wrap = h('div', { class: 'gen-form' });
  wrap.append(header('New app or package', 'Create a new workspace in this monorepo — empty, or copied from an existing package or a GitHub example.', [h('span', { class: 'tc-badge' }, 'built-in')]));

  const field = (key: string, label: string, control: HTMLElement, hint?: string | Node, required = false) =>
    h(
      'div',
      { class: `tc-field gen-field${err[key] ? ' invalid' : ''}`, 'data-field': key },
      h('label', null, label, required ? h('span', { class: 'req', title: 'Required' }, '*') : null),
      control,
      hint ? h('div', { class: 'hint' }, hint) : null,
      err[key] ? h('div', { class: 'gen-error' }, icon('error'), err[key]!) : null,
    );

  const radios = (name: string, options: Array<[string, string, string?]>, value: string, onChange: (v: string) => void) =>
    h(
      'div',
      { class: 'gen-radios', role: 'radiogroup' },
      ...options.map(([v, label, desc]) =>
        h('label', { class: 'gen-check', title: desc ?? '' }, h('input', { type: 'radio', name, checked: value === v, onchange: () => onChange(v) }), label, desc ? h('span', { class: 'tc-muted' }, ` — ${desc}`) : null),
      ),
    );

  const update = (rerender = false) => {
    save();
    if (rerender) rerenderMain();
    else updateWorkspaceFooter();
  };

  const destInput = h('input', {
    type: 'text',
    value: ws.destination ?? '',
    spellcheck: 'false',
    list: 'gen-dest-suggestions',
    oninput: (e: Event) => {
      ws.destination = (e.target as HTMLInputElement).value;
      destinationTouched = true;
      update();
    },
  }) as HTMLInputElement;

  wrap.append(
    field(
      'name',
      'Name',
      h('input', {
        type: 'text',
        value: ws.name,
        placeholder: ws.type === 'app' ? 'my-app' : '@repo/my-package',
        spellcheck: 'false',
        oninput: (e: Event) => {
          ws.name = (e.target as HTMLInputElement).value;
          if (!destinationTouched) {
            ws.destination = wsDestinationDefault();
            destInput.value = ws.destination;
          }
          update();
        },
      }),
      'The package.json "name" of the new workspace.',
      true,
    ),
    field('type', 'Type', radios('ws-type', [['package', 'Package'], ['app', 'App']], ws.type, (v) => {
      ws.type = v as 'app' | 'package';
      update(true);
    })),
    field(
      'method',
      'Start from',
      radios(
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
  );

  if (ws.method === 'copy') {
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
    wrap.append(field('copySource', 'Copy from', sel, undefined, true));
    if (isUrl) {
      wrap.append(
        field(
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
        field(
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
    }
  }

  const suggestions = h('datalist', { id: 'gen-dest-suggestions' });
  for (const g of state.workspaceGlobs.filter((x) => !x.startsWith('!'))) {
    const dir = g.replace(/\/?\*.*$/, '');
    if (dir) suggestions.append(h('option', { value: `${dir}/${ws.name.replace(/^@[^/]+\//, '') || 'my-package'}` }));
  }
  wrap.append(
    field(
      'destination',
      'Destination',
      h('div', null, destInput, suggestions),
      err.destinationWarn
        ? h('span', { class: 'gen-warn' }, icon('warning'), err.destinationWarn)
        : state.folder !== undefined
          ? `Relative to the repository root. Prefilled from the Explorer folder "${state.folder || '.'}".`
          : `Relative to the repository root. Must match a workspace glob (${state.workspaceGlobs.join(', ') || 'none found'}).`,
    ),
  );

  // dependencies
  const deps = new Set(ws.dependencies ?? []);
  const depFilter = { q: '' };
  const depList = h('div', { class: 'gen-checklist gen-deps' });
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
  const depCount = h('span', { class: 'tc-muted' }, deps.size ? `${deps.size} selected` : '');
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
  wrap.append(
    h(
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
      h('div', { class: 'hint' }, 'turbo asks "Add workspace dependencies?" in the terminal — answer No; Turbo Console adds the packages selected here once the workspace is created.'),
    ),
    h(
      'details',
      { class: 'gen-advanced' },
      h('summary', null, 'Advanced'),
      h(
        'label',
        { class: 'gen-check' },
        h('input', {
          type: 'checkbox',
          checked: !!ws.showAllDependencies,
          onchange: (e: Event) => {
            ws.showAllDependencies = (e.target as HTMLInputElement).checked;
            update();
          },
        }),
        'Show all dependencies in turbo\'s own dependency prompt (--show-all-dependencies)',
      ),
    ),
  );

  const footer = h('footer', { class: 'gen-footer', id: 'gen-footer' });
  fillWorkspaceFooter(footer);
  wrap.append(footer);
  return wrap;
}

function updateWorkspaceFooter() {
  const footer = document.getElementById('gen-footer');
  if (footer) fillWorkspaceFooter(footer);
  if (showErrors) {
    const err = wsErrors();
    document.querySelectorAll<HTMLElement>('[data-field]').forEach((f) => {
      const key = f.dataset.field!;
      f.classList.toggle('invalid', !!err[key]);
      f.querySelector('.gen-error')?.remove();
      if (err[key]) f.append(h('div', { class: 'gen-error' }, icon('error'), err[key]!));
    });
  }
}

function fillWorkspaceFooter(footer: HTMLElement) {
  footer.replaceChildren();
  footer.append(h('div', { class: 'gen-footer-label' }, 'Command'), commandBox(displayCommand(buildWorkspaceArgs(ws))));
  footer.append(h('div', { class: 'gen-footer-hint' }, icon('terminal'), 'Runs in the terminal; turbo asks about workspace dependencies interactively.'));
  const running = status?.kind === 'running';
  footer.append(
    h(
      'div',
      { class: 'gen-buttons' },
      h(
        'button',
        {
          class: 'tc-btn',
          disabled: running,
          onclick: () => {
            const e = wsErrors();
            if (e.name || e.copySource || e.destination) {
              showErrors = true;
              rerenderMain();
              return;
            }
            send({ type: 'generateWorkspace', options: { ...ws, name: ws.name.trim(), destination: ws.destination?.trim() } });
          },
        },
        icon('play'),
        'Generate',
      ),
    ),
  );
  const st = statusLine();
  if (st) footer.append(st);
}

function rerenderMain() {
  const main = document.getElementById('gen-main');
  if (!main) return render();
  const scroll = main.scrollTop;
  main.replaceChildren(renderMain());
  main.scrollTop = scroll;
}

// ---------------------------------------------------------------------------------------------- messages

onMessage<HostMessage>((msg) => {
  switch (msg.type) {
    case 'state': {
      const folderChanged = msg.state.folder !== state.folder;
      state = msg.state;
      if (state.select && state.select !== appliedSelect) selected = appliedSelect = state.select;
      if (folderChanged) {
        destinationTouched = false;
        inferTypeFromFolder(state.folder);
      }
      render();
      break;
    }
    case 'select':
      if (msg.id) selected = msg.id;
      if (msg.folder !== state.folder) {
        destinationTouched = false;
        // re-derive path-like defaults for the new folder
        for (const k of Object.keys(answers)) delete answers[k];
      }
      state = { ...state, folder: msg.folder, folderPackage: msg.folderPackage, select: undefined };
      inferTypeFromFolder(msg.folder);
      if (!msg.id) {
        selected = undefined;
        pickDefaultSelection();
      }
      save();
      render();
      break;
    case 'running':
      status = { kind: 'running', label: msg.label };
      selected === WORKSPACE_ID ? updateWorkspaceFooter() : updateFooter(current());
      break;
    case 'finished':
      status = { kind: msg.ok ? 'ok' : 'error', label: msg.label, files: msg.files };
      selected === WORKSPACE_ID ? updateWorkspaceFooter() : updateFooter(current());
      break;
  }
});

render();
ready();

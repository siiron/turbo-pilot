// Custom Plop/Turborepo generator form, prompt controls, and footer.
import { type Answer, buildCustomArgs, displayCommand, isRequired, selectableChoices } from '../../features/generate/genArgs';
import type { GeneratorInfo, PromptInfo } from '../../features/generate/types';
import { h, icon } from '../shared/vscode';
import {
  answersFor,
  type GenActions,
  type GenUiState,
  missingRequiredPrompts,
  promptFieldError,
  promptNote,
  workspaceLabel,
} from './state';
import { fillFooterContent, formHeader, notice } from './ui';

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

function renderListControl(p: PromptInfo, id: string, value: Answer, set: (v: Answer) => void): HTMLElement {
  const choices = p.choices ?? [];
  const selectable = selectableChoices(p);
  if (selectable.length <= 4 && choices.every((c) => !c.separator)) {
    const group = h('div', { class: 'gen-radios', role: 'radiogroup', id });
    for (const c of selectable) {
      group.append(h('label', { class: 'gen-check' }, h('input', { type: 'radio', name: id, checked: value === c.index, onchange: () => set(c.index) }), c.name || String(c.value)));
    }
    return group;
  }
  const select = h('select', { id, onchange: (e: Event) => set(Number((e.target as HTMLSelectElement).value)) }) as HTMLSelectElement;
  let optgroup: HTMLElement | undefined;
  for (const c of choices) {
    if (c.separator) {
      optgroup = h('optgroup', { label: c.name || '──────' });
      select.append(optgroup);
      continue;
    }
    const opt = h('option', { value: String(c.index), disabled: !!c.disabled }, c.name || String(c.value)) as HTMLOptionElement;
    opt.selected = value === c.index;
    (optgroup ?? select).append(opt);
  }
  return select;
}

function renderCheckboxControl(p: PromptInfo, id: string, value: Answer, set: (v: Answer) => void): HTMLElement {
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
  return box;
}

function renderScalarControl(type: string, p: PromptInfo, id: string, value: Answer, set: (v: Answer) => void): HTMLElement {
  if (type === 'editor') {
    return h('textarea', { id, rows: 6, value: String(value ?? ''), oninput: (e: Event) => set((e.target as HTMLTextAreaElement).value) });
  }
  if (type === 'number') {
    return h('input', {
      id,
      type: 'number',
      value: value === undefined ? '' : String(value),
      oninput: (e: Event) => {
        const v = (e.target as HTMLInputElement).value;
        set(v === '' ? undefined : Number(v));
      },
    });
  }
  return h('input', {
    id,
    type: type === 'password' ? 'password' : 'text',
    value: String(value ?? ''),
    placeholder: p.dynamicDefault ? '(default computed at runtime)' : '',
    spellcheck: 'false',
    oninput: (e: Event) => set((e.target as HTMLInputElement).value),
  });
}

function updatePromptErrorInPlace(p: PromptInfo, value: Answer, showErrors: boolean): void {
  if (!showErrors) return;
  const field = document.querySelector(`[data-prompt="${CSS.escape(p.name)}"]`);
  if (!field) return;
  const err = promptFieldError(p, value, showErrors);
  field.classList.toggle('invalid', !!err);
  field.querySelector('.gen-error')?.remove();
  if (err) field.append(h('div', { class: 'gen-error' }, icon('error'), err));
}

function renderPrompt(s: GenUiState, g: GeneratorInfo, p: PromptInfo, a: Record<string, Answer>, actions: GenActions): HTMLElement {
  const id = `f-${p.name}`;
  const note = promptNote(p);
  if (note) return fieldShell(p, h('div', { class: 'gen-terminal-note' }, icon('terminal'), note));

  const set = (v: Answer) => {
    a[p.name] = v;
    actions.save();
    updateCustomFooter(s, g, actions);
    updatePromptErrorInPlace(p, v, s.showErrors);
  };
  const type = p.type || 'input';
  const value = a[p.name];
  const error = promptFieldError(p, value, s.showErrors);

  if (type === 'confirm') {
    const ctrl = h('label', { class: 'gen-check' }, h('input', { id, type: 'checkbox', checked: !!value, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), p.message);
    return fieldShell(p, ctrl, { inlineLabel: true });
  }
  if (type === 'list' || type === 'rawlist' || type === 'expand') {
    return fieldShell(p, renderListControl(p, id, value, set), { error });
  }
  if (type === 'checkbox') {
    return fieldShell(p, renderCheckboxControl(p, id, value, set), { error });
  }
  return fieldShell(p, renderScalarControl(type, p, id, value, set), { error });
}

function fillCustomFooter(footer: HTMLElement, s: GenUiState, g: GeneratorInfo | undefined, actions: GenActions): void {
  if (!g) {
    footer.replaceChildren();
    return;
  }
  const a = answersFor(s, g);
  const enc = buildCustomArgs(g, a);
  const running = s.status?.kind === 'running';
  fillFooterContent(footer, {
    cmd: displayCommand(enc.args),
    onCopy: (text) => actions.send({ type: 'copyCommand', text }),
    hint: !g.dynamicPrompts && enc.interactive.length ? `Answered in the terminal: ${enc.interactive.map((i) => i.name).join(', ')}` : undefined,
    status: s.status,
    root: s.state.root,
    buttons: [
      h(
        'button',
        {
          class: 'tc-btn secondary',
          title: 'Run `turbo gen` and answer every prompt in the terminal',
          disabled: running,
          onclick: () => actions.send({ type: 'generate', generatorId: g.id, answers: a, interactive: true }),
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
            const missing = missingRequiredPrompts(g, a);
            if (missing.length) {
              s.showErrors = true;
              actions.rerenderMain();
              document.querySelector<HTMLElement>(`[data-prompt="${CSS.escape(missing[0].name)}"] input, [data-prompt="${CSS.escape(missing[0].name)}"] textarea`)?.focus();
              return;
            }
            actions.send({ type: 'generate', generatorId: g.id, answers: a });
          },
        },
        icon('play'),
        'Generate',
      ),
    ],
  });
}

export function updateCustomFooter(s: GenUiState, g: GeneratorInfo | undefined, actions: GenActions): void {
  const footer = document.getElementById('gen-footer');
  if (footer) fillCustomFooter(footer, s, g, actions);
}

function renderCustomFields(s: GenUiState, g: GeneratorInfo, a: Record<string, Answer>, visible: PromptInfo[], actions: GenActions): HTMLElement[] {
  const requiredCount = visible.filter(isRequired).length;
  const toolbar = h(
    'div',
    { class: 'gen-toolbar' },
    h(
      'label',
      { class: 'gen-check' },
      h('input', {
        type: 'checkbox',
        checked: s.onlyRequired,
        onchange: (e: Event) => {
          s.onlyRequired = (e.target as HTMLInputElement).checked;
          actions.save();
          actions.rerenderMain();
        },
      }),
      'Show only required',
    ),
    h('span', { class: 'tc-muted' }, `${visible.length} option${visible.length === 1 ? '' : 's'}${requiredCount ? ` · ${requiredCount} required` : ''}`),
  );
  const fields = h('div', { class: 'gen-fields' });
  for (const p of visible) {
    if (s.onlyRequired && !isRequired(p)) continue;
    fields.append(renderPrompt(s, g, p, a, actions));
  }
  if (!fields.childElementCount) {
    fields.append(h('p', { class: 'tc-muted' }, 'No required options. Uncheck "Show only required" to see all options.'));
  }
  return [toolbar, fields];
}

export function renderCustomForm(s: GenUiState, g: GeneratorInfo, actions: GenActions): HTMLElement {
  const a = answersFor(s, g);
  const visible = g.prompts.filter((p) => !p.hidden);
  const wrap = h('div', { class: 'gen-form' });
  wrap.append(formHeader(g.name, g.description, [h('span', { class: 'tc-badge' }, workspaceLabel(g.workspace))], { label: g.configRelPath, path: g.configPath }));
  if (g.ambiguous) {
    wrap.append(notice('warning', `Another generator is also named "${g.name}" and turbo can't qualify generators of scoped packages. turbo may ask which one to run.`));
  }
  if (g.dynamicPrompts) {
    wrap.append(notice('info', 'This generator computes its prompts at runtime, so it runs interactively in the terminal.'));
  } else if (!visible.length) {
    wrap.append(notice('info', 'This generator has no prompts.'));
  } else {
    wrap.append(...renderCustomFields(s, g, a, visible, actions));
  }
  const footer = h('footer', { class: 'gen-footer', id: 'gen-footer' });
  fillCustomFooter(footer, s, g, actions);
  wrap.append(footer);
  return wrap;
}

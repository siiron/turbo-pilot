// Shared DOM primitives for the graph webview.
import { h, icon } from '../shared/vscode';

export function toolButton(iconName: string, title: string, onclick: () => void, active = false): HTMLElement {
  return h('button', { class: `gv-icon-btn${active ? ' active' : ''}`, title, 'aria-label': title, onclick }, icon(iconName));
}

export function btn(label: string, onclick: () => void, secondary = false, iconName?: string): HTMLElement {
  return h('button', { class: `tc-btn${secondary ? ' secondary' : ''}`, onclick }, iconName ? icon(iconName) : null, label);
}

export function section(title: string | Array<Node | string>, ...children: Array<Node | null | false>): HTMLElement {
  return h('div', { class: 'gv-section' }, h('div', { class: 'gv-section-title' }, ...(Array.isArray(title) ? title : [title])), ...children);
}

export function checkbox(label: string | Node, checked: boolean, onchange: (v: boolean) => void, title?: string): HTMLElement {
  const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
  input.checked = checked;
  input.addEventListener('change', () => onchange(input.checked));
  return h('label', { class: 'gv-check', title }, input, label);
}

export function searchBox(value: string, placeholder: string, oninput: (v: string) => void): HTMLElement {
  const input = h('input', { type: 'text', placeholder, value }) as HTMLInputElement;
  input.addEventListener('input', () => oninput(input.value));
  return h('div', { class: 'gv-search' }, icon('search'), input);
}

export function layoutDirectionControl(direction: 'TB' | 'LR', onChange: (d: 'TB' | 'LR') => void): HTMLElement {
  return h(
    'div',
    { class: 'gv-inline' },
    h('label', null, 'Layout'),
    h(
      'div',
      { class: 'gv-segmented' },
      h('button', { class: direction === 'TB' ? 'active' : '', onclick: () => onChange('TB') }, icon('arrow-down'), 'Top-down'),
      h('button', { class: direction === 'LR' ? 'active' : '', onclick: () => onChange('LR') }, icon('arrow-right'), 'Left-right'),
    ),
  );
}

export function nameChips(names: string[], onclick: (n: string) => void, empty: string): HTMLElement {
  if (!names.length) return h('div', { class: 'gv-empty-inline' }, empty);
  return h('div', { class: 'gv-chips' }, ...names.map((n) => h('span', { class: 'gv-tag link', title: n, onclick: () => onclick(n) }, n)));
}

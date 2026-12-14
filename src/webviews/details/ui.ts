// Shared DOM primitives for the Package Details webview.
import { h, icon } from '../shared/vscode';

export function btn(label: string, onclick: () => void, opts: { secondary?: boolean; icon?: string; title?: string; disabled?: boolean } = {}): HTMLElement {
  return h(
    'button',
    { class: `tc-btn${opts.secondary ? ' secondary' : ''}`, onclick, title: opts.title, disabled: opts.disabled },
    opts.icon ? icon(opts.icon, opts.icon === 'loading' ? 'tc-spinner' : '') : null,
    label,
  );
}

export function iconBtn(name: string, title: string, onclick: (e: MouseEvent) => void): HTMLElement {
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

export function badge(text: string, kind = '', title?: string): HTMLElement {
  return h('span', { class: `tc-badge ${kind}`.trim(), title }, text);
}

export function chip(text: string, opts: { onclick?: () => void; title?: string; icon?: string } = {}): HTMLElement {
  return h('span', { class: `pd-chip${opts.onclick ? ' link' : ''}`, title: opts.title, onclick: opts.onclick }, opts.icon ? icon(opts.icon) : null, text);
}

export function chips(values: string[] | undefined, empty: string | HTMLElement): HTMLElement {
  if (!values?.length) return typeof empty === 'string' ? h('span', { class: 'default' }, empty) : empty;
  return h('div', { class: 'pd-chips' }, ...values.map((v) => chip(v)));
}

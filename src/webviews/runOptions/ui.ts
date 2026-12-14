// Shared DOM primitives for the Run Options webview.
import { h, icon } from '../shared/vscode';

export function card(title: string, iconName: string, body: Array<HTMLElement | null | false>, extra?: HTMLElement): HTMLElement {
  return h('section', { class: 'tc-card ro-card' }, h('div', { class: 'ro-card-title' }, icon(iconName), h('h2', null, title), h('div', { class: 'spacer' }), extra ?? null), ...body);
}

export function segmented<T extends string>(items: Array<{ value: T; label: string; icon: string }>, current: T, onChange: (v: T) => void): HTMLElement {
  const wrap = h('div', { class: 'ro-seg', role: 'radiogroup' });
  const buttons = items.map((it) => {
    const b = h('button', { class: `ro-seg-btn${it.value === current ? ' active' : ''}`, role: 'radio', 'aria-checked': String(it.value === current) }, icon(it.icon), it.label);
    b.addEventListener('click', () => {
      buttons.forEach((x) => {
        x.classList.toggle('active', x === b);
        x.setAttribute('aria-checked', String(x === b));
      });
      onChange(it.value);
    });
    return b;
  });
  wrap.append(...buttons);
  return wrap;
}

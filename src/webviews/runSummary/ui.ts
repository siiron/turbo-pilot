// Shared DOM helpers for the Run Summary webview.
import type { TaskView } from '../../features/cache/summary';
import { h, icon } from '../shared/vscode';
import { STATUS_CLASS, STATUS_ICON, STATUS_LABEL } from './state';

export function fmtTime(ts: number | undefined): string {
  return ts ? new Date(ts).toLocaleString() : '–';
}

export function statusBadge(t: TaskView): HTMLElement {
  const cls = STATUS_CLASS[t.status];
  const source = t.cacheSource?.toLowerCase();
  const title = source ? `${STATUS_LABEL[t.status]} (${source})` : STATUS_LABEL[t.status];
  const label = t.status === 'HIT' && source ? `HIT · ${source}` : t.status;
  return h('span', { class: `rs-status ${cls}`, title }, icon(STATUS_ICON[t.status]), label);
}

export function iconButton(name: string, title: string, onclick: (e: MouseEvent) => void): HTMLElement {
  return h(
    'button',
    {
      class: 'rs-icon-btn',
      title,
      'aria-label': title,
      onclick: (e: MouseEvent) => {
        e.stopPropagation();
        onclick(e);
      },
    },
    icon(name),
  );
}

// Shared DOM helpers for the Generate webview forms and footers.
import { h, icon, openFile } from '../shared/vscode';
import { type GenStatus, joinRoot } from './state';

export function formHeader(
  title: string,
  desc: string | undefined,
  badges: HTMLElement[],
  source?: { label: string; path: string },
): HTMLElement {
  return h(
    'header',
    { class: 'gen-header' },
    h('div', { class: 'gen-header-row' }, h('h1', null, title), ...badges),
    desc ? h('p', { class: 'gen-desc' }, desc) : null,
    source ? h('a', { class: 'gen-source', title: source.path, onclick: () => openFile(source.path) }, icon('go-to-file'), source.label) : null,
  );
}

export function notice(kind: 'info' | 'warning' | 'error', ...children: Array<Node | string>): HTMLElement {
  return h('div', { class: `gen-notice ${kind}` }, icon(kind === 'info' ? 'info' : kind), h('div', null, ...children));
}

function commandBox(cmd: string, onCopy: (text: string) => void): HTMLElement {
  return h(
    'div',
    { class: 'gen-command' },
    h('code', { title: cmd }, cmd),
    h('button', { class: 'icon-btn', title: 'Copy command', 'aria-label': 'Copy command', onclick: () => onCopy(cmd) }, icon('copy')),
  );
}

function createdFilesList(files: string[], root: string | undefined): HTMLElement | null {
  if (!files.length) return null;
  return h(
    'ul',
    { class: 'gen-files' },
    ...files.slice(0, 20).map((f) => h('li', null, h('a', { onclick: () => openFile(joinRoot(root, f)) }, icon('file'), f))),
    files.length > 20 ? h('li', { class: 'tc-muted' }, `… and ${files.length - 20} more`) : null,
  );
}

function statusLine(status: GenStatus | undefined, root: string | undefined): HTMLElement | null {
  if (!status) return null;
  if (status.kind === 'running') {
    return h('div', { class: 'gen-status running' }, icon('loading', 'tc-spinner'), `Running ${status.label} in the terminal…`);
  }
  const ok = status.kind === 'ok';
  const files = status.files ?? [];
  const fileSuffix = files.length ? ` — ${files.length} file${files.length === 1 ? '' : 's'} created` : '';
  const summary = ok ? `${status.label} finished${fileSuffix}.` : `${status.label} failed or was stopped. Check the terminal output.`;
  return h(
    'div',
    { class: `gen-status ${ok ? 'ok' : 'error'}` },
    h('div', null, icon(ok ? 'pass' : 'error'), summary),
    createdFilesList(files, root),
  );
}

export function fillFooterContent(
  footer: HTMLElement,
  opts: {
    cmd: string;
    onCopy: (text: string) => void;
    hint?: string;
    buttons: HTMLElement[];
    status: GenStatus | undefined;
    root: string | undefined;
  },
): void {
  const nodes: Array<Node | null> = [
    h('div', { class: 'gen-footer-label' }, 'Command'),
    commandBox(opts.cmd, opts.onCopy),
    opts.hint ? h('div', { class: 'gen-footer-hint' }, icon('terminal'), opts.hint) : null,
    h('div', { class: 'gen-buttons' }, ...opts.buttons),
    statusLine(opts.status, opts.root),
  ];
  footer.replaceChildren(...nodes.filter((n): n is Node => n !== null));
}

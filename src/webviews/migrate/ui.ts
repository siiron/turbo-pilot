// Shared UI primitives and helpers for the Migrate wizard webview.
import type { CodemodEntry, CodemodStatus, FileChange, StepStatus, ViewModel, WebviewMessage, WizardStep } from '../../features/migrate/protocol';
import { h, icon, openExternal, post } from '../shared/vscode';

export const send = (m: WebviewMessage): void => post(m);

export const goto = (step: WizardStep): void => send({ type: 'goto', step });

export function loading(text: string): HTMLElement {
  return h('div', { class: 'tc-empty' }, h('div', { class: 'mg-loading' }, icon('loading', 'codicon-modifier-spin'), ' ', text));
}

export function btn(
  label: string,
  onclick: () => void,
  opts: { icon?: string; secondary?: boolean; disabled?: boolean; title?: string } = {},
): HTMLElement {
  return h(
    'button',
    { class: `tc-btn${opts.secondary ? ' secondary' : ''}`, onclick, disabled: !!opts.disabled, title: opts.title },
    opts.icon ? icon(opts.icon) : null,
    label,
  );
}

export function iconBtn(name: string, title: string, onclick: () => void, disabled = false): HTMLElement {
  const handler = (e: Event) => {
    // Buttons can live inside <summary>: do not toggle the <details>.
    e.preventDefault();
    e.stopPropagation();
    onclick();
  };
  return h('button', { class: 'mg-icon-btn', title, 'aria-label': title, onclick: handler, disabled }, icon(name));
}

export function link(label: string, url: string, iconName = 'link-external'): HTMLElement {
  return h(
    'a',
    {
      href: '#',
      onclick: (e: Event) => {
        e.preventDefault();
        openExternal(url);
      },
      class: 'mg-link',
    },
    label,
    ' ',
    icon(iconName, 'mg-link-icon'),
  );
}

const PILL_MAP: Record<string, [string, string, string]> = {
  pending: ['Pending', '', 'circle-large-outline'],
  idle: ['Not started', '', 'circle-large-outline'],
  running: ['Running', 'running', 'loading'],
  'no-changes': ['No changes', 'neutral', 'dash'],
  previewed: ['Changes previewed', 'info', 'eye'],
  applied: ['Applied', 'success', 'check'],
  succeeded: ['Done', 'success', 'check'],
  failed: ['Failed', 'error', 'error'],
  skipped: ['Skipped', '', 'debug-step-over'],
};

export function pill(status: CodemodStatus | StepStatus): HTMLElement {
  const [label, cls, ic] = PILL_MAP[status] ?? [status, '', 'circle'];
  return h('span', { class: `mg-pill ${cls}` }, icon(ic, status === 'running' ? 'codicon-modifier-spin' : ''), label);
}

export function md(text: string): HTMLElement {
  // Render `code` spans from codemod descriptions.
  const out = h('span');
  text.split(/(`[^`]+`)/).forEach((part) => {
    out.append(part.startsWith('`') && part.endsWith('`') ? h('code', null, part.slice(1, -1)) : part);
  });
  return out;
}

export function footer(...children: Array<HTMLElement | null>): HTMLElement {
  return h('div', { class: 'mg-footer' }, ...children);
}

export function fileChip(name: string | undefined, f: FileChange, diffable: boolean): HTMLElement {
  const kindIcon = f.kind === 'created' ? 'diff-added' : f.kind === 'deleted' ? 'diff-removed' : 'diff-modified';
  return h(
    'button',
    {
      class: 'mg-file-chip',
      title: diffable ? 'Open diff' : 'Open file',
      onclick: () => (diffable ? send({ type: 'openDiff', name, path: f.path }) : send({ type: 'openRepoFile', path: f.path })),
    },
    icon(kindIcon),
    h('span', { class: 'mono' }, f.path),
    h('span', { class: 'mg-add' }, `+${f.additions}`),
    h('span', { class: 'mg-del' }, `−${f.deletions}`),
  );
}

function codemodFilesInline(c: CodemodEntry): HTMLElement | null {
  if (!c.files?.length || c.status !== 'applied') return null;
  return h('span', { class: 'mg-files-inline' }, c.files.map((f) => fileChip(undefined, f, false)));
}

export function codemodStatusList(items: CodemodEntry[], showFiles: boolean): HTMLElement {
  return h(
    'ul',
    { class: 'mg-apply-list' },
    items.map((c) =>
      h(
        'li',
        null,
        pill(c.status),
        h('span', { class: 'mono' }, c.name),
        showFiles ? codemodFilesInline(c) : null,
        c.error ? h('div', { class: 'mg-error mono' }, c.error) : null,
      ),
    ),
  );
}

export function canContinue(m: ViewModel): boolean {
  if (!m.targetVersion || !m.effectiveFrom) return false;
  if (m.git.status === 'dirty' && !m.state.force && m.state.applyStatus === 'idle') return false;
  return true;
}

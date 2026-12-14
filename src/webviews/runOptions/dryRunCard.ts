// Dry run result panel for Run Options.
import type { DryRunRow } from '../../features/taskRunner/runOptionsProtocol';
import { h, icon, openFile } from '../shared/vscode';
import type { RunOptionsActions, RunOptionsViewState } from './state';
import { card } from './ui';

function dryCacheBadge(r: DryRunRow, noScript: boolean): HTMLElement {
  if (noScript) return h('span', { class: 'tc-badge ro-dim-badge' }, 'no script');
  if (r.cacheStatus === 'HIT') {
    const src = r.cacheSource ? ` (${r.cacheSource})` : '';
    const saved = r.timeSaved ? ` · saves ${(r.timeSaved / 1000).toFixed(1)}s` : '';
    return h('span', { class: 'tc-badge success', title: `Cache hit${src}${saved}` }, icon('pass'), 'HIT');
  }
  return h('span', { class: 'tc-badge warning' }, icon('circle-large-outline'), r.cacheStatus);
}

function dryRow(r: DryRunRow): HTMLElement {
  const noScript = r.command === '<NONEXISTENT>';
  return h(
    'tr',
    { class: noScript ? 'ro-none' : '' },
    h('td', null, h('a', { title: `Open ${r.directory || '.'}/package.json`, onclick: () => r.packageJsonPath && openFile(r.packageJsonPath) }, r.taskId)),
    h('td', null, dryCacheBadge(r, noScript)),
    h('td', null, h('code', { class: 'ro-hash', title: r.hash }, r.hash.slice(0, 12))),
    h('td', null, r.dependencies.length ? h('div', { class: 'ro-deps' }, ...r.dependencies.map((d) => h('code', { class: 'ro-token' }, d))) : h('span', { class: 'tc-muted' }, '—')),
    h('td', null, noScript ? h('span', { class: 'tc-muted' }, '—') : h('code', { class: 'ro-cmd' }, r.command)),
  );
}

export function renderDry(el: HTMLElement | undefined, s: RunOptionsViewState, actions: RunOptionsActions): void {
  if (!el) return;
  const { dry } = s;
  if (dry.status === 'idle') {
    el.replaceChildren();
    return;
  }
  const close = h('button', { class: 'ro-icon-btn', title: 'Close', onclick: () => { s.dry = { status: 'idle' }; actions.renderDry(); } }, icon('close'));
  if (dry.status === 'loading') {
    el.replaceChildren(card('Dry run', 'beaker', [h('div', { class: 'ro-loading' }, icon('loading', 'tc-spinner codicon-modifier-spin'), h('span', null, 'Computing task graph…')), h('code', { class: 'ro-cmd-small' }, dry.command)]));
    return;
  }
  if (dry.status === 'error') {
    el.replaceChildren(card('Dry run failed', 'error', [h('pre', { class: 'ro-error' }, dry.message), h('code', { class: 'ro-cmd-small' }, dry.command)], close));
    return;
  }
  const { rows } = dry;
  const hits = rows.filter((r) => r.cacheStatus === 'HIT').length;
  const noCommand = rows.filter((r) => r.command === '<NONEXISTENT>').length;
  const summary = h(
    'div',
    { class: 'tc-row ro-dry-summary' },
    h('span', { class: 'tc-badge' }, `${rows.length} task${rows.length === 1 ? '' : 's'}`),
    h('span', { class: 'tc-badge success' }, icon('database'), `${hits} cached`),
    h('span', { class: 'tc-badge warning' }, icon('debug-restart'), `${rows.length - hits - noCommand} to run`),
    noCommand ? h('span', { class: 'tc-badge ro-dim-badge', title: 'Tasks without a script in the package' }, `${noCommand} no-op`) : null,
    h('span', { class: 'tc-muted' }, `${dry.packages.length} package${dry.packages.length === 1 ? '' : 's'} · ${(dry.durationMs / 1000).toFixed(1)}s`),
  );
  const table = rows.length
    ? h(
        'div',
        { class: 'ro-table-wrap' },
        h(
          'table',
          { class: 'tc-table ro-dry-table' },
          h('thead', null, h('tr', null, h('th', null, 'Task'), h('th', null, 'Cache'), h('th', null, 'Hash'), h('th', null, 'Depends on'), h('th', null, 'Command'))),
          h('tbody', null, ...rows.map(dryRow)),
        ),
      )
    : h('div', { class: 'tc-empty' }, 'No tasks would run. Check the task names and filters.');
  el.replaceChildren(card('Dry run result', 'beaker', [summary, table, h('code', { class: 'ro-cmd-small' }, dry.command)], close));
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

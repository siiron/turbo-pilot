// Header and KPI summary cards for the Run Summary webview.
import { formatDuration as fmtDuration } from '../../features/cache/format';
import type { RunSummaryInMsg } from '../../features/cache/runSummaryProtocol';
import type { RunSummaryView } from '../../features/cache/summary';
import { h, icon } from '../shared/vscode';
import { fmtTime } from './ui';

type MetaItem = [iconName: string, label: string, value: string | HTMLElement];

function buildHeaderMeta(v: RunSummaryView): MetaItem[] {
  const meta: MetaItem[] = [
    ['calendar', 'Started', fmtTime(v.startTime)],
    ['watch', 'Ended', fmtTime(v.endTime)],
    ['clock', 'Duration', fmtDuration(v.durationMs)],
    ['debug-console', 'Exit code', String(v.exitCode ?? '–')],
  ];
  if (v.turboVersion) meta.push(['versions', 'Turbo', v.turboVersion]);
  if (v.scm?.branch || v.scm?.sha) {
    const shaEl = v.scm.sha ? h('code', { class: 'rs-sha', title: v.scm.sha }, ` ${v.scm.sha.slice(0, 8)}`) : '';
    meta.push(['git-branch', 'Git', h('span', null, v.scm.branch ?? '', shaEl)]);
  }
  if (v.envMode) meta.push(['symbol-variable', 'Env mode', v.envMode]);
  if (v.user) meta.push(['account', 'User', v.user]);
  meta.push(['package', 'Packages', String(v.packages.length)]);
  return meta;
}

function renderStatusBadge(v: RunSummaryView): HTMLElement {
  if (v.success) return h('span', { class: 'tc-badge success' }, icon('pass'), 'Success');
  const exitSuffix = v.exitCode !== undefined ? ` (exit ${v.exitCode})` : '';
  return h('span', { class: 'tc-badge error' }, icon('error'), `Failed${exitSuffix}`);
}

export function renderHeader(v: RunSummaryView, send: (m: RunSummaryInMsg) => void): HTMLElement {
  const fullTurbo = v.success && v.stats.total > 0 && v.stats.cached === v.stats.total;
  const titleIcon = v.success ? (fullTurbo ? 'zap' : 'pass-filled') : 'error';
  const meta = buildHeaderMeta(v);

  return h(
    'header',
    { class: 'rs-header' },
    h(
      'div',
      { class: 'tc-header' },
      h('span', { class: `rs-title-icon ${v.success ? 'ok' : 'bad'}` }, icon(titleIcon)),
      h('h1', { class: 'rs-title' }, h('code', null, v.command)),
      renderStatusBadge(v),
      fullTurbo ? h('span', { class: 'tc-badge rs-fullturbo', title: 'Every task was restored from cache' }, icon('zap'), 'FULL TURBO') : null,
      h('span', { class: 'spacer' }),
      h('button', { class: 'tc-btn secondary', title: 'Run this command again (with --summarize)', onclick: () => send({ type: 'rerun' }) }, icon('debug-rerun'), 'Re-run'),
      h('button', { class: 'tc-btn secondary', title: 'Open the raw summary JSON', onclick: () => send({ type: 'openJson' }) }, icon('json'), 'Open JSON'),
    ),
    h(
      'div',
      { class: 'rs-meta' },
      meta.map(([ic, label, value]) => h('div', { class: 'rs-meta-item' }, icon(ic), h('span', { class: 'tc-muted' }, `${label}:`), h('span', null, value))),
    ),
  );
}

function renderKpiTile(ic: string, label: string, value: string, sub: string | HTMLElement, cls = ''): HTMLElement {
  return h(
    'div',
    { class: `tc-card rs-kpi ${cls}` },
    h('div', { class: 'rs-kpi-label' }, icon(ic), label),
    h('div', { class: 'rs-kpi-value' }, value),
    h('div', { class: 'rs-kpi-sub tc-muted' }, sub),
  );
}

export function renderKpis(v: RunSummaryView): HTMLElement {
  const s = v.stats;
  const pct = Math.round(s.hitRate * 100);
  const bar = h('div', { class: 'rs-meter', title: `${pct}% cache hits` }, h('div', { class: 'rs-meter-fill', style: { width: `${pct}%` } }));
  return h(
    'section',
    { class: 'rs-kpis' },
    renderKpiTile('checklist', 'Tasks', String(s.total), `${s.executed} executed · ${s.cached} cached`),
    renderKpiTile('database', 'Cache hits', `${pct}%`, h('div', null, bar, h('div', null, `${s.cached} of ${s.total} tasks`)), pct === 100 ? 'good' : ''),
    renderKpiTile('zap', 'Time saved', fmtDuration(s.timeSaved), s.timeSaved ? 'by restoring from cache' : 'no cache hits'),
    renderKpiTile(s.failed ? 'error' : 'pass', 'Failures', String(s.failed), s.failed ? 'tasks exited non-zero' : 'all tasks succeeded', s.failed ? 'bad' : 'good'),
  );
}

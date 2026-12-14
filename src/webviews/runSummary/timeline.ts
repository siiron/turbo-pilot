// Gantt timeline and floating tooltip for the Run Summary webview.
import { formatDuration as fmtDuration } from '../../features/cache/format';
import type { RunSummaryView } from '../../features/cache/summary';
import { h, icon } from '../shared/vscode';
import { getTimedTasks, niceStep, STATUS_ICON, type TimedTask } from './state';
import { statusBadge } from './ui';

let tooltipEl: HTMLElement | undefined;

function showTooltip(e: MouseEvent, content: HTMLElement): void {
  if (!tooltipEl) {
    tooltipEl = h('div', { class: 'rs-tooltip', role: 'tooltip' });
    document.body.append(tooltipEl);
  }
  tooltipEl.replaceChildren(content);
  tooltipEl.style.display = 'block';
  const pad = 14;
  const r = tooltipEl.getBoundingClientRect();
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  if (x + r.width > window.innerWidth - 8) x = e.clientX - r.width - pad;
  if (y + r.height > window.innerHeight - 8) y = e.clientY - r.height - pad;
  tooltipEl.style.left = `${Math.max(4, x)}px`;
  tooltipEl.style.top = `${Math.max(4, y)}px`;
}

export function hideTooltip(): void {
  if (tooltipEl) tooltipEl.style.display = 'none';
}

function renderTaskTooltip(t: TimedTask, start: number): HTMLElement {
  return h(
    'div',
    null,
    h('div', { class: 'rs-tip-title' }, t.taskId),
    h('div', null, statusBadge(t)),
    h('div', null, `Duration: ${fmtDuration(t.durationMs)}`),
    h('div', null, `Start: +${fmtDuration(t.startTime - start)} · End: +${fmtDuration(t.endTime - start)}`),
    t.status === 'HIT' && t.timeSaved ? h('div', null, `Saved: ${fmtDuration(t.timeSaved)}`) : null,
    t.exitCode !== undefined ? h('div', null, `Exit code: ${t.exitCode}`) : null,
    t.dependencies.length ? h('div', { class: 'tc-muted' }, `Depends on: ${t.dependencies.join(', ')}`) : null,
  );
}

function renderGanttAxis(total: number, step: number): HTMLElement {
  const axis = h('div', { class: 'rs-gantt-axis' });
  for (let x = 0; x <= total + 1e-6; x += step) {
    const pct = (x / total) * 100;
    if (pct > 100.5) break;
    axis.append(h('span', { class: 'rs-tick', style: { left: `${pct}%` } }, fmtDuration(x)));
  }
  return axis;
}

function renderGanttRow(t: TimedTask, start: number, total: number, onFocusTask: (taskId: string) => void): HTMLElement {
  const left = ((t.startTime - start) / total) * 100;
  const width = ((t.endTime - t.startTime) / total) * 100;
  const cls = t.status === 'HIT' ? 'hit' : t.status === 'FAILED' ? 'failed' : 'miss';
  const bar = h('div', {
    class: `rs-bar ${cls}`,
    style: { left: `${left}%`, width: `max(3px, ${width}%)` },
    onmousemove: (e: MouseEvent) => showTooltip(e, renderTaskTooltip(t, start)),
    onmouseleave: hideTooltip,
    onclick: () => onFocusTask(t.taskId),
  });
  const labelStyle = left + width > 80 ? { right: `${100 - left + 0.5}%` } : { left: `calc(${left + width}% + 4px)` };
  const durLabel = h('span', { class: 'rs-bar-label', style: labelStyle }, fmtDuration(t.durationMs));
  return h(
    'div',
    { class: 'rs-gantt-row' },
    h('div', { class: 'rs-gantt-label', title: t.taskId, onclick: () => onFocusTask(t.taskId) }, icon(STATUS_ICON[t.status], `rs-ic-${cls}`), h('span', null, t.taskId)),
    h('div', { class: 'rs-gantt-track' }, bar, durLabel),
  );
}

export function renderTimeline(v: RunSummaryView, onFocusTask: (taskId: string) => void): HTMLElement {
  const tasks = getTimedTasks(v.tasks);
  const card = h('section', { class: 'tc-card rs-timeline-card' });
  const legend = h(
    'div',
    { class: 'rs-legend' },
    h('span', null, h('i', { class: 'rs-swatch hit' }), 'Cache hit'),
    h('span', null, h('i', { class: 'rs-swatch miss' }), 'Executed'),
    h('span', null, h('i', { class: 'rs-swatch failed' }), 'Failed'),
  );
  card.append(h('div', { class: 'rs-card-head' }, h('h2', null, icon('graph-line'), ' Timeline'), h('span', { class: 'spacer' }), legend));
  if (!tasks.length) {
    card.append(h('div', { class: 'tc-muted rs-pad' }, 'No task timing information in this summary.'));
    return card;
  }

  const start = Math.min(v.startTime ?? Number.POSITIVE_INFINITY, ...tasks.map((t) => t.startTime));
  const end = Math.max(v.endTime ?? 0, ...tasks.map((t) => t.endTime));
  const total = Math.max(1, end - start);
  const step = niceStep(total);
  const rows = h('div', { class: 'rs-gantt-rows' }, tasks.map((t) => renderGanttRow(t, start, total, onFocusTask)));
  const taskCountLabel = `${tasks.length} task${tasks.length === 1 ? '' : 's'}`;
  const gantt = h(
    'div',
    { class: 'rs-gantt' },
    h('div', { class: 'rs-gantt-row rs-gantt-head' }, h('div', { class: 'rs-gantt-label tc-muted' }, taskCountLabel), h('div', { class: 'rs-gantt-track' }, renderGanttAxis(total, step))),
    h('div', { class: 'rs-gantt-body', onscroll: hideTooltip }, rows),
  );
  // Vertical grid lines at every axis tick
  gantt.style.setProperty('--rs-step', `${(step / total) * 100}%`);
  card.append(gantt);
  return card;
}

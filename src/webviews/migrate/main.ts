// Migrate wizard webview entry point (viewType turboPilot.migrate).
import { type ApplyLogLine, type HostMessage, type ViewModel, WIZARD_STEPS, type WizardStep } from '../../features/migrate/protocol';
import { h, icon, onMessage, ready } from '../shared/vscode';
import { apply, summary } from './applySummarySteps';
import { overview } from './overviewStep';
import { plan, preview } from './planPreviewSteps';
import { btn, iconBtn, loading, send } from './ui';
import './style.css';

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');
const root: HTMLElement = rootEl;

let model: ViewModel | undefined;
let logEl: HTMLElement | undefined;
let logOpen = true;

const STEP_RENDERERS: Record<WizardStep, (m: ViewModel) => HTMLElement> = {
  overview,
  plan,
  preview,
  apply,
  summary,
};

function appendLogLine(el: HTMLElement, line: ApplyLogLine, scroll: boolean): void {
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  el.querySelector('.mg-log-empty')?.remove();
  el.append(h('div', { class: `mg-log-line ${line.kind ?? ''}` }, line.text));
  if (scroll && atBottom) el.scrollTop = el.scrollHeight;
}

function header(m: ViewModel): HTMLElement {
  const s = m.state;
  const busy = !!m.busy;
  return h(
    'div',
    { class: 'tc-header mg-header' },
    h('div', { class: 'mg-logo' }, icon('arrow-up')),
    h(
      'div',
      null,
      h('h1', null, 'Migrate Turborepo'),
      h(
        'div',
        { class: 'tc-muted' },
        h('span', { class: 'mono' }, s.rootName),
        ' · ',
        s.packageManager,
        m.effectiveFrom || m.targetVersion ? ' · ' : '',
        m.effectiveFrom ? h('span', { class: 'mono' }, m.effectiveFrom) : null,
        m.targetVersion ? [' → ', h('span', { class: 'mono' }, m.targetVersion)] : null,
      ),
    ),
    h('span', { class: 'spacer' }),
    iconBtn('refresh', 'Refresh versions, git status and codemods', () => send({ type: 'refresh' }), busy),
    btn('Start Over', () => send({ type: 'reset' }), { icon: 'discard', secondary: true, disabled: busy }),
  );
}

function stepper(m: ViewModel): HTMLElement {
  const cur = WIZARD_STEPS.findIndex((x) => x.id === m.state.step);
  const busy = !!m.busy;
  return h(
    'ol',
    { class: 'mg-stepper' },
    WIZARD_STEPS.map((st, i) => {
      const done = i < cur || (st.id === 'summary' && !!m.state.completedAt);
      const reachable = i <= Math.max(m.state.maxStep, cur) && !busy;
      return h(
        'li',
        { class: `${i === cur ? 'current' : ''} ${done ? 'done' : ''} ${reachable ? 'reachable' : ''}` },
        h(
          'button',
          { onclick: () => reachable && send({ type: 'goto', step: st.id }), disabled: !reachable, 'aria-current': i === cur ? 'step' : undefined },
          h('span', { class: 'mg-step-num' }, done && i !== cur ? icon('check') : String(i + 1)),
          h('span', { class: 'mg-step-label' }, st.label),
        ),
      );
    }),
  );
}

function busyBar(label: string): HTMLElement {
  return h(
    'div',
    { class: 'mg-busy' },
    h('div', { class: 'mg-progress' }),
    h('div', { class: 'mg-busy-row' }, icon('loading', 'codicon-modifier-spin'), h('span', null, label), h('span', { class: 'spacer' }), btn('Cancel', () => send({ type: 'cancel' }), { secondary: true, icon: 'close' })),
  );
}

function logPanel(m: ViewModel): HTMLElement {
  const el = h('div', { class: 'tc-log mg-log', role: 'log', 'aria-live': 'polite' });
  for (const l of m.state.log) appendLogLine(el, l, false);
  logEl = el;
  requestAnimationFrame(() => {
    el.scrollTop = el.scrollHeight;
  });
  const details = h(
    'details',
    {
      class: 'mg-log-panel',
      open: logOpen,
      ontoggle: (e: Event) => {
        logOpen = (e.target as HTMLDetailsElement).open;
      },
    },
    h(
      'summary',
      null,
      icon('output'),
      ' Output',
      m.state.log.length ? h('span', { class: 'tc-badge mg-tiny' }, String(m.state.log.length)) : null,
      h('span', { class: 'spacer' }),
      iconBtn('clear-all', 'Clear output', () => send({ type: 'clearLog' }), !!m.busy),
    ),
    el,
  );
  if (!m.state.log.length) el.append(h('div', { class: 'tc-muted mg-log-empty' }, 'Output from dry runs, codemods and installs appears here.'));
  return details;
}

function page(m: ViewModel): HTMLElement {
  const s = m.state;
  return h(
    'div',
    { class: 'tc-page mg-page' },
    header(m),
    stepper(m),
    m.busy ? busyBar(m.busy) : null,
    h('div', { class: 'mg-content' }, STEP_RENDERERS[s.step](m)),
    s.step !== 'overview' || s.log.length ? logPanel(m) : null,
  );
}

function render(): void {
  const scrollY = window.scrollY;
  root.replaceChildren(model ? page(model) : loading('Loading migration assistant…'));
  window.scrollTo(0, scrollY);
}

onMessage<HostMessage>((msg) => {
  if (msg.type === 'model') {
    model = msg.model;
    render();
  } else if (msg.type === 'busy') {
    if (model) {
      model.busy = msg.busy;
      render();
    }
  } else if (msg.type === 'log') {
    model?.state.log.push(msg.line);
    if (logEl) appendLogLine(logEl, msg.line, true);
  }
});

ready();
render();

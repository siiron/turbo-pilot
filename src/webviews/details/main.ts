// Package Details webview entry point.
import type { DetailsHostMessage, DetailsWebviewMessage } from '../../features/details/protocol';
import { h, icon, onMessage, post, ready, vscode } from '../shared/vscode';
import { renderDepsSection, renderExternalSection, renderPackageTurboSection } from './depsSection';
import { renderHeader, renderNav } from './header';
import { createDetailsState, type ViewState } from './state';
import { renderTasksSection } from './tasksSection';
import { btn } from './ui';
import './style.css';

const state = createDetailsState(vscode.getState<ViewState>());
const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');
const root: HTMLElement = rootEl;

const send = (m: DetailsWebviewMessage) => post(m);
const save = () => vscode.setState(state.view);

function render(): void {
  const scroll = window.scrollY;
  if (state.model === undefined) {
    root.replaceChildren(h('div', { class: 'tc-empty' }, icon('loading', 'tc-spinner'), ' Loading package…'));
    return;
  }
  if (state.model === null) {
    root.replaceChildren(
      h('div', { class: 'tc-empty' }, h('p', null, icon('warning'), ' ', state.missing ?? 'Package not found.'), btn('Refresh workspace', () => send({ type: 'refresh' }), { icon: 'refresh', secondary: true })),
    );
    return;
  }
  const m = state.model;
  const page = h(
    'div',
    { class: 'pd-page' },
    renderHeader(m, state.cache, send),
    renderNav(m),
    renderTasksSection(m, state, { send, save, onRender: render }),
    renderDepsSection(m),
    renderExternalSection(m, state, save),
    renderPackageTurboSection(m),
  );
  root.replaceChildren(page);
  window.scrollTo(0, scroll);
}

onMessage<DetailsHostMessage>((msg) => {
  switch (msg.type) {
    case 'model': {
      const changedPackage = state.model && msg.model && state.model.name !== msg.model.name;
      state.model = msg.model;
      state.missing = msg.missing;
      // Cache info is tied to file contents; a workspace change makes it stale.
      if (state.cache.status === 'ok' || changedPackage) state.cache = { status: 'idle' };
      render();
      return;
    }
    case 'cacheLoading':
      state.cache = { status: 'loading' };
      render();
      return;
    case 'cacheInfo':
      state.cache = { status: 'ok', tasks: msg.tasks, turboVersion: msg.turboVersion, at: msg.at };
      render();
      return;
    case 'cacheError':
      state.cache = { status: 'error', message: msg.message };
      render();
      return;
  }
});

render();
ready();

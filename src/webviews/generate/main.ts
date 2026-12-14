// Generate webview entry point: mounts layout, persists UI state, and dispatches host messages.
import type { GenerateState, HostMessage, WebviewMessage } from '../../features/generate/types';
import { h, icon, initialState, onMessage, post, ready, vscode } from '../shared/vscode';
import { renderCustomForm, updateCustomFooter } from './customForm';
import { renderSidebar } from './sidebar';
import {
  applyFolderType,
  createGenUiState,
  currentGenerator,
  type GenActions,
  type Persisted,
  pickDefaultSelection,
  WORKSPACE_ID,
} from './state';
import { renderWorkspaceForm, updateWorkspaceFooter } from './workspaceForm';
import './style.css';

const s = createGenUiState(initialState<GenerateState>(), vscode.getState<Persisted>() ?? {});
const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');
const root: HTMLElement = rootEl;

const send = (m: WebviewMessage) => post(m);
const save = () =>
  vscode.setState<Persisted>({
    selected: s.selected,
    onlyRequired: s.onlyRequired,
    answers: s.answers,
    workspace: { ...s.ws, name: '', destination: '' },
  });

function renderMain(): HTMLElement {
  if (s.selected === WORKSPACE_ID) return renderWorkspaceForm(s, actions);
  const g = currentGenerator(s);
  if (!g) {
    return h('div', { class: 'tc-empty' }, s.state.loading ? h('span', null, icon('loading', 'tc-spinner'), ' Loading generators…') : 'Select a generator.');
  }
  return renderCustomForm(s, g, actions);
}

function render(): void {
  root.replaceChildren();
  if (s.state.noWorkspace) {
    root.append(
      h(
        'div',
        { class: 'tc-empty' },
        icon('warning'),
        h('p', null, 'No Turborepo workspace found (no root turbo.json).'),
        h('button', { class: 'tc-btn', onclick: () => send({ type: 'refresh' }) }, icon('refresh'), 'Retry'),
      ),
    );
    return;
  }
  pickDefaultSelection(s);
  root.append(h('div', { class: 'gen-layout' }, renderSidebar(s, actions), h('main', { class: 'gen-main', id: 'gen-main' }, renderMain())));
}

function rerenderMain(): void {
  const main = document.getElementById('gen-main');
  if (!main) {
    render();
    return;
  }
  const scroll = main.scrollTop;
  main.replaceChildren(renderMain());
  main.scrollTop = scroll;
}

const actions: GenActions = { send, save, render, rerenderMain };

function refreshActiveFooter(): void {
  if (s.selected === WORKSPACE_ID) updateWorkspaceFooter(s, actions);
  else updateCustomFooter(s, currentGenerator(s), actions);
}

type HostHandlers = { [K in HostMessage['type']]: (msg: Extract<HostMessage, { type: K }>) => void };

const hostHandlers: HostHandlers = {
  state(msg) {
    const folderChanged = msg.state.folder !== s.state.folder;
    s.state = msg.state;
    if (s.state.select && s.state.select !== s.appliedSelect) s.selected = s.appliedSelect = s.state.select;
    if (folderChanged) {
      s.destinationTouched = false;
      applyFolderType(s.ws, s.state.folder);
    }
    render();
  },
  select(msg) {
    if (msg.id) s.selected = msg.id;
    if (msg.folder !== s.state.folder) {
      s.destinationTouched = false;
      for (const k of Object.keys(s.answers)) delete s.answers[k];
    }
    s.state = { ...s.state, folder: msg.folder, folderPackage: msg.folderPackage, select: undefined };
    applyFolderType(s.ws, msg.folder);
    if (!msg.id) {
      s.selected = undefined;
      pickDefaultSelection(s);
    }
    save();
    render();
  },
  running(msg) {
    s.status = { kind: 'running', label: msg.label };
    refreshActiveFooter();
  },
  finished(msg) {
    s.status = { kind: msg.ok ? 'ok' : 'error', label: msg.label, files: msg.files };
    refreshActiveFooter();
  },
};

onMessage<HostMessage>((msg) => {
  (hostHandlers[msg.type] as (m: HostMessage) => void)(msg);
});

render();
ready();

// Expandable per-task details pane for the Run Summary webview.
import type { RunSummaryInMsg } from '../../features/cache/runSummaryProtocol';
import type { TaskView } from '../../features/cache/summary';
import { executeCommand, h, icon, openFile } from '../shared/vscode';
import { pkgFile } from './state';

export interface DetailsActions {
  send: (m: RunSummaryInMsg) => void;
  onFocusTask: (taskId: string) => void;
}

function section(title: string, ic: string, body: Node | string | null, count?: number): HTMLElement | null {
  if (body === null) return null;
  const badge = count !== undefined ? h('span', { class: 'tc-badge' }, String(count)) : null;
  return h('div', { class: 'rs-detail' }, h('h3', null, icon(ic), ` ${title}`, badge), body);
}

function chipList(items: string[], onclick?: (s: string) => void): HTMLElement {
  if (!items.length) return h('span', { class: 'tc-muted' }, 'none');
  return h(
    'div',
    { class: 'rs-chips' },
    items.map((s) => (onclick ? h('a', { class: 'rs-tag link', onclick: () => onclick(s), title: 'Show this task' }, s) : h('span', { class: 'rs-tag' }, s))),
  );
}

function renderInputsTable(t: TaskView, inputs: Array<[string, string]>): HTMLElement {
  if (!inputs.length) return h('span', { class: 'tc-muted' }, 'none');
  return h(
    'div',
    { class: 'rs-scroll' },
    h(
      'table',
      { class: 'rs-kv' },
      h(
        'tbody',
        null,
        inputs.map(([file, hash]) =>
          h(
            'tr',
            null,
            h('td', null, h('a', { onclick: () => openFile(pkgFile(t, file)), title: pkgFile(t, file) }, file)),
            h('td', null, h('code', { class: 'rs-hash' }, hash.slice(0, 12))),
          ),
        ),
      ),
    ),
  );
}

function renderHashesTable(t: TaskView): HTMLElement {
  return h(
    'table',
    { class: 'rs-kv' },
    h(
      'tbody',
      null,
      h('tr', null, h('td', null, 'Task hash'), h('td', null, h('code', null, t.hash))),
      t.hashOfExternalDependencies ? h('tr', null, h('td', null, 'External deps'), h('td', null, h('code', null, t.hashOfExternalDependencies))) : null,
      t.framework ? h('tr', null, h('td', null, 'Framework'), h('td', null, t.framework)) : null,
    ),
  );
}

function renderOutputsBody(t: TaskView): HTMLElement {
  const cachedList = t.expandedOutputs.length
    ? h('div', { class: 'rs-scroll' }, h('ul', { class: 'rs-list' }, t.expandedOutputs.map((f) => h('li', null, h('code', null, f)))))
    : h('span', { class: 'tc-muted' }, 'none');
  return h('div', null, h('div', { class: 'rs-sub' }, 'Globs'), chipList(t.outputs), h('div', { class: 'rs-sub' }, 'Cached files'), cachedList);
}

function renderEnvRow(kind: string, entry: string): HTMLElement {
  const sepIdx = entry.indexOf('=');
  const name = sepIdx < 0 ? entry : entry.slice(0, sepIdx);
  const valHash = sepIdx < 0 ? '' : entry.slice(sepIdx + 1).slice(0, 12);
  return h('tr', null, h('td', null, h('code', null, name)), h('td', { class: 'tc-muted' }, kind), h('td', null, h('code', { class: 'rs-hash', title: 'Hash of value' }, valHash)));
}

function renderEnvBody(t: TaskView, envAll: Array<[string, string]>): HTMLElement {
  if (!envAll.length && !t.env.specified.length) return h('span', { class: 'tc-muted' }, 'none');
  const declared = t.env.specified.length ? h('div', null, h('div', { class: 'rs-sub' }, 'Declared'), chipList(t.env.specified)) : null;
  const table = envAll.length ? h('table', { class: 'rs-kv' }, h('tbody', null, envAll.map(([kind, entry]) => renderEnvRow(kind, entry)))) : null;
  return h('div', null, declared, table);
}

export function renderDetails(t: TaskView, knownTaskIds: Set<string>, actions: DetailsActions): HTMLElement {
  const inputs = Object.entries(t.inputs).sort(([a], [b]) => a.localeCompare(b));
  const envAll: Array<[string, string]> = [
    ...t.env.configured.map((e): [string, string] => ['configured', e]),
    ...t.env.inferred.map((e): [string, string] => ['inferred', e]),
    ...t.env.passthrough.map((e): [string, string] => ['passthrough', e]),
  ];
  const jump = (id: string) => (knownTaskIds.has(id) ? actions.onFocusTask(id) : executeCommand('turboPilot.showTaskGraphForTask', id));
  const commandBody = t.command ? h('code', { class: 'rs-block' }, t.command) : h('span', { class: 'tc-muted' }, 'no script (task not defined in package.json)');

  return h(
    'div',
    { class: 'rs-details' },
    h(
      'div',
      { class: 'rs-details-actions' },
      h('button', { class: 'tc-btn secondary', onclick: () => actions.send({ type: 'openLog', taskId: t.taskId }) }, icon('output'), 'Open log'),
      h('button', { class: 'tc-btn secondary', onclick: () => executeCommand('turboPilot.showTaskGraphForTask', t.taskId) }, icon('git-merge'), 'Show in task graph'),
      h('button', { class: 'tc-btn secondary', onclick: () => actions.send({ type: 'revealDir', taskId: t.taskId }) }, icon('folder-opened'), 'Reveal package'),
    ),
    t.error ? h('div', { class: 'rs-error' }, icon('error'), h('span', null, t.error)) : null,
    h(
      'div',
      { class: 'rs-details-grid' },
      section('Command', 'terminal', commandBody),
      section('Hashes', 'key', renderHashesTable(t)),
      section('Dependencies', 'arrow-left', chipList(t.dependencies, jump), t.dependencies.length),
      section('Dependents', 'arrow-right', chipList(t.dependents, jump), t.dependents.length),
      section('Inputs', 'files', renderInputsTable(t, inputs), inputs.length),
      section('Outputs', 'output', renderOutputsBody(t), t.expandedOutputs.length),
      section('Environment variables', 'symbol-variable', renderEnvBody(t, envAll), envAll.length),
      section('Resolved task definition', 'settings', h('pre', { class: 'rs-pre' }, JSON.stringify(t.definition, null, 2))),
    ),
  );
}

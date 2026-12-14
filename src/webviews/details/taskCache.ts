// Dry-run cache inspection block inside a Package Details task card.
import type { PackageDetailsModel } from '../../features/details/model';
import type { DetailsWebviewMessage } from '../../features/details/protocol';
import type { GraphTask } from '../../features/graph/model';
import { h, icon } from '../shared/vscode';
import { formatCacheStatus } from './state';
import { chips } from './ui';

function renderCacheInputs(info: GraphTask, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  const inputs = Object.entries(info.inputs).sort(([a], [b]) => a.localeCompare(b));
  if (!inputs.length) return h('span', { class: 'default' }, 'no files');
  return h(
    'details',
    { class: 'pd-collapsible' },
    h('summary', null, `${inputs.length} file${inputs.length === 1 ? '' : 's'}`),
    h(
      'div',
      { class: 'pd-files' },
      ...inputs.map(([file, hash]) =>
        h(
          'div',
          null,
          h('a', { title: file, onclick: () => send({ type: 'openRelative', directory: info.directory, file }) }, file),
          h('span', { class: 'hash' }, hash.slice(0, 10)),
        ),
      ),
    ),
  );
}

function renderCacheOutputs(m: PackageDetailsModel, info: GraphTask, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  if (!info.expandedOutputs.length) return h('span', { class: 'default' }, info.outputs.length ? 'nothing cached yet' : 'none');
  return h(
    'details',
    { class: 'pd-collapsible' },
    h('summary', null, `${info.expandedOutputs.length} cached file${info.expandedOutputs.length === 1 ? '' : 's'}`),
    h(
      'div',
      { class: 'pd-files' },
      ...info.expandedOutputs.map((f) => h('div', null, h('a', { title: f, onclick: () => send({ type: 'openRelative', directory: m.root, file: f }) }, f))),
    ),
  );
}

export function renderCacheBlock(m: PackageDetailsModel, info: GraphTask, send: (m: DetailsWebviewMessage) => void): HTMLElement {
  const status = formatCacheStatus(info);
  const envAll = [...info.env.specified, ...info.env.configured, ...info.env.inferred];
  const savedNote = info.cacheStatus === 'HIT' && info.timeSaved ? h('span', { class: 'tc-muted' }, ` — saves ${(info.timeSaved / 1000).toFixed(1)}s`) : null;
  const logPath = info.logFile;

  return h(
    'div',
    { class: 'pd-cache' },
    h('h4', null, icon('database'), 'Cache'),
    h(
      'dl',
      { class: 'pd-kv', style: { marginTop: '0' } },
      h('dt', null, 'status'),
      h('dd', null, status, savedNote),
      h('dt', null, 'hash'),
      h('dd', null, h('code', null, info.hash)),
      h('dt', null, 'inputs'),
      h('dd', null, renderCacheInputs(info, send)),
      h('dt', null, 'outputs'),
      h('dd', null, renderCacheOutputs(m, info, send)),
      ...(envAll.length ? [h('dt', null, 'env (hashed)'), h('dd', null, chips(envAll, ''))] : []),
      ...(info.env.passThrough.length ? [h('dt', null, 'env (pass-through)'), h('dd', null, chips(info.env.passThrough, ''))] : []),
      ...(logPath ? [h('dt', null, 'log file'), h('dd', null, h('a', { onclick: () => send({ type: 'openLog', path: logPath }) }, icon('output'), ' ', logPath))] : []),
    ),
  );
}

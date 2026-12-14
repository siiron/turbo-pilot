// Step 2 (Plan) and Step 3 (Preview) for the Migrate wizard.
import type { CodemodEntry, ViewModel } from '../../features/migrate/protocol';
import { h, icon, openExternal } from '../shared/vscode';
import { btn, fileChip, footer, goto, iconBtn, loading, md, pill, send } from './ui';

function catalogNote(m: ViewModel): HTMLElement {
  const s = m.state;
  if (s.catalogSource === 'loading') return h('span', { class: 'tc-muted' }, icon('loading', 'codicon-modifier-spin'), ' Loading codemods from @turbo/codemod…');
  if (s.catalogSource === 'live') return h('span', { class: 'tc-muted' }, icon('package'), ` @turbo/codemod ${s.codemodPackageVersion ?? ''}`);
  return h('span', { class: 'tc-muted', title: 'Could not download @turbo/codemod; showing the bundled list.' }, icon('debug-disconnect'), ' bundled codemod list (offline)');
}

function codemodRow(m: ViewModel, c: CodemodEntry): HTMLElement {
  const applied = !!c.done;
  const busy = !!m.busy;
  return h(
    'tr',
    { class: c.selected ? '' : 'mg-unselected' },
    h(
      'td',
      { class: 'mg-col-check' },
      h('input', {
        type: 'checkbox',
        checked: c.selected,
        disabled: applied || busy,
        onchange: (e: Event) => send({ type: 'toggleCodemod', name: c.name, on: (e.target as HTMLInputElement).checked }),
      }),
    ),
    h(
      'td',
      null,
      h('div', { class: 'mg-codemod-name mono' }, c.name, c.idempotent ? null : h('span', { class: 'tc-badge warning mg-tiny', title: 'Running this transform twice may change files again' }, 'not idempotent')),
      h('div', { class: 'tc-muted' }, md(c.description)),
      c.files?.length ? h('div', { class: 'mg-files-inline' }, c.files.map((f) => fileChip(c.name, f, c.status === 'previewed'))) : null,
      c.error ? h('div', { class: 'mg-error mono' }, c.error) : null,
    ),
    h('td', { class: 'mono' }, c.introducedIn),
    h('td', null, pill(c.status)),
    h(
      'td',
      { class: 'mg-col-actions' },
      iconBtn('debug-alt', 'Dry run (preview this codemod and the selected ones before it)', () => send({ type: 'dryRun', name: c.name }), busy || applied),
      h(
        'a',
        {
          href: '#',
          class: 'mg-icon-btn',
          title: 'Documentation',
          onclick: (e: Event) => {
            e.preventDefault();
            openExternal(c.docsUrl);
          },
        },
        icon('book'),
      ),
    ),
  );
}

function planBody(m: ViewModel, list: CodemodEntry[], selectedCount: number): Node {
  const s = m.state;
  if (s.catalogSource === 'loading' && !list.length) return loading('Loading codemods…');
  if (!list.length) {
    return h(
      'div',
      { class: 'tc-empty mg-empty' },
      icon('pass', 'mg-empty-icon'),
      h('h3', null, 'No codemods needed'),
      h('div', null, `No @turbo/codemod transforms apply between ${m.effectiveFrom ?? '?'} and ${m.targetVersion ?? '?'}.`),
      h('div', null, 'You can go straight to updating the turbo package.'),
    );
  }
  const locked = s.applyStatus === 'running';
  return h(
    'table',
    { class: 'tc-table mg-codemods' },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        h(
          'th',
          { class: 'mg-col-check' },
          h('input', {
            type: 'checkbox',
            title: 'Select all',
            checked: selectedCount === list.length,
            disabled: locked,
            onchange: (e: Event) => send({ type: 'selectAll', on: (e.target as HTMLInputElement).checked }),
          }),
        ),
        h('th', null, 'Codemod'),
        h('th', null, 'Introduced'),
        h('th', null, 'Status'),
        h('th', { class: 'mg-col-actions' }, ''),
      ),
    ),
    h('tbody', null, list.map((c) => codemodRow(m, c))),
  );
}

export function plan(m: ViewModel): HTMLElement {
  const s = m.state;
  const list = s.codemods;
  const selected = list.filter((c) => c.selected);
  const busy = !!m.busy;
  const nextBtn = list.length
    ? btn(
        'Next: Preview Changes',
        () => {
          goto('preview');
          if (s.previewStatus === 'idle' && selected.length) send({ type: 'dryRun' });
        },
        { icon: 'arrow-right', disabled: busy || !selected.length },
      )
    : btn('Next: Update turbo', () => goto('apply'), { icon: 'arrow-right', disabled: busy });

  return h(
    'div',
    null,
    h(
      'section',
      { class: 'tc-card' },
      h('div', { class: 'tc-row mg-card-head' }, h('h2', null, icon('checklist'), ` Codemods (${selected.length}/${list.length} selected)`), h('span', { class: 'spacer' }), catalogNote(m)),
      h(
        'p',
        { class: 'tc-muted' },
        'These transforms from ',
        h('code', null, '@turbo/codemod'),
        ` apply when upgrading ${m.effectiveFrom ?? '?'} → ${m.targetVersion ?? '?'}. Idempotent transforms from the whole current major are included when crossing majors, matching `,
        h('code', null, 'codemod migrate'),
        '.',
      ),
      planBody(m, list, selected.length),
    ),
    footer(btn('Back', () => goto('overview'), { secondary: true, icon: 'arrow-left' }), h('span', { class: 'spacer' }), list.length ? btn('Skip Preview', () => goto('apply'), { secondary: true, disabled: busy }) : null, nextBtn),
  );
}

function previewStepCard(m: ViewModel, c: CodemodEntry): HTMLElement {
  const filesOrNote = c.files?.length
    ? h('div', { class: 'mg-files' }, c.files.map((f) => fileChip(c.name, f, c.status === 'previewed')))
    : c.status === 'no-changes'
      ? h('div', { class: 'tc-muted' }, 'Nothing to change.')
      : null;

  return h(
    'div',
    { class: 'mg-step-card' },
    h(
      'div',
      { class: 'tc-row' },
      h('span', { class: 'mono mg-codemod-name' }, c.name),
      h('span', { class: 'spacer' }),
      pill(c.status),
      iconBtn('debug-alt', 'Dry run again', () => send({ type: 'dryRun', name: c.name }), !!m.busy || !!c.done),
    ),
    filesOrNote,
    c.error ? h('div', { class: 'mg-error mono' }, c.error) : null,
  );
}

function previewBody(m: ViewModel, sel: CodemodEntry[]): Node {
  const s = m.state;
  if (!sel.length) return h('div', { class: 'tc-empty' }, 'No codemods selected.');
  if (s.previewStatus === 'idle' && !sel.some((c) => c.status === 'previewed' || c.status === 'no-changes')) {
    return h(
      'div',
      { class: 'tc-empty mg-empty' },
      icon('diff', 'mg-empty-icon'),
      h('h3', null, 'Preview the changes'),
      h('div', null, 'Runs the selected codemods on a temporary copy of your config files. Nothing in your repo is modified.'),
      h('div', { class: 'mg-empty-actions' }, btn('Run Dry Run', () => send({ type: 'dryRun' }), { icon: 'debug-alt', disabled: !!m.busy })),
    );
  }
  const combined = s.combined;
  return h(
    'div',
    null,
    s.previewError ? h('div', { class: 'mg-callout error' }, icon('error'), h('div', { class: 'mono mg-small' }, s.previewError)) : null,
    combined
      ? h(
          'div',
          { class: 'mg-combined' },
          h('h3', null, icon('files'), ` All changes (${combined.length} file${combined.length === 1 ? '' : 's'})`),
          combined.length ? h('div', { class: 'mg-files' }, combined.map((f) => fileChip(undefined, f, true))) : h('div', { class: 'tc-muted' }, 'The selected codemods do not change any files. You can still update turbo.'),
          h('div', { class: 'tc-muted mg-hint' }, 'Click a file to open a diff between the current file and the result after all selected codemods.'),
        )
      : null,
    h('h3', { class: 'mg-subhead' }, icon('list-ordered'), ' Per codemod'),
    h('div', { class: 'mg-steps' }, sel.map((c) => previewStepCard(m, c))),
  );
}

export function preview(m: ViewModel): HTMLElement {
  const sel = m.state.codemods.filter((c) => c.selected);
  const busy = !!m.busy;
  return h(
    'div',
    null,
    h(
      'section',
      { class: 'tc-card' },
      h(
        'div',
        { class: 'tc-row mg-card-head' },
        h('h2', null, icon('diff'), ' Preview'),
        h('span', { class: 'spacer' }),
        sel.length ? btn('Dry Run All Selected', () => send({ type: 'dryRun' }), { secondary: true, icon: 'debug-alt', disabled: busy }) : null,
      ),
      previewBody(m, sel),
    ),
    footer(btn('Back', () => goto('plan'), { secondary: true, icon: 'arrow-left' }), h('span', { class: 'spacer' }), btn('Next: Apply', () => goto('apply'), { icon: 'arrow-right', disabled: busy })),
  );
}

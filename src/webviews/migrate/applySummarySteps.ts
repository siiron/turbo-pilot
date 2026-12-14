// Step 4 (Apply) and Step 5 (Summary) for the Migrate wizard.
import type { CodemodEntry, StepStatus, ViewModel } from '../../features/migrate/protocol';
import { h, icon, openExternal } from '../shared/vscode';
import { btn, codemodStatusList, footer, goto, pill, send } from './ui';

function stepNumContent(n: number, status: StepStatus): Node | string {
  if (status === 'succeeded') return icon('check');
  if (status === 'failed') return icon('error');
  if (status === 'running') return icon('loading', 'codicon-modifier-spin');
  return String(n);
}

function stepRow(n: number, title: string, status: StepStatus, desc: Node | string, actions: Array<HTMLElement | null>, extra?: Node | null): HTMLElement {
  return h(
    'div',
    { class: `mg-apply-step ${status}` },
    h('div', { class: 'mg-apply-num' }, stepNumContent(n, status)),
    h('div', { class: 'mg-apply-body' }, h('div', { class: 'tc-row' }, h('h3', null, title), pill(status)), h('div', { class: 'tc-muted' }, desc), extra ?? null, h('div', { class: 'tc-row mg-apply-actions' }, ...actions)),
  );
}

function codemodsStep(m: ViewModel, sel: CodemodEntry[], pending: CodemodEntry[], dirtyBlocked: boolean): HTMLElement {
  const codemodStatus: StepStatus = !sel.length ? 'succeeded' : m.state.applyStatus;
  const desc = sel.length ? `Runs ${sel.length} selected codemod${sel.length === 1 ? '' : 's'} on your repository, one by one.` : 'No codemods selected.';
  const actionBtn = sel.length
    ? btn(pending.length ? `Apply ${pending.length} Codemod${pending.length === 1 ? '' : 's'}` : 'All Applied', () => send({ type: 'apply' }), {
        icon: 'run-all',
        disabled: !!m.busy || !pending.length || dirtyBlocked,
        title: dirtyBlocked ? 'The git working tree is dirty. Enable "Force" on the Overview step.' : undefined,
      })
    : null;
  return stepRow(1, 'Apply codemods', codemodStatus, desc, [actionBtn], sel.length ? codemodStatusList(sel, true) : null);
}

function installStep(m: ViewModel, sel: CodemodEntry[]): HTMLElement {
  const s = m.state;
  const canInstall = !m.busy && (!sel.length || s.applyStatus === 'succeeded') && !!m.installCommand;
  const needsCodemods = !canInstall && sel.length > 0 && s.applyStatus !== 'succeeded';
  return stepRow(
    2,
    `Update turbo to ${m.targetVersion ?? '?'}`,
    s.installStatus,
    h('span', null, 'Installs the new version with your package manager: ', h('code', null, m.installCommand ?? '—')),
    [
      btn(s.installStatus === 'succeeded' ? 'Reinstall' : 'Update turbo', () => send({ type: 'install' }), {
        icon: 'cloud-download',
        disabled: !canInstall,
        secondary: s.installStatus === 'succeeded',
        title: needsCodemods ? 'Apply the codemods first' : undefined,
      }),
    ],
    s.installError ? h('div', { class: 'mg-error mono' }, s.installError) : null,
  );
}

function verifyStep(m: ViewModel): HTMLElement {
  const s = m.state;
  const disabled = !!m.busy || s.installStatus !== 'succeeded';
  return stepRow(
    3,
    'Verify (optional)',
    s.verifyStatus,
    'Ask the new turbo to load the migrated configuration.',
    [
      btn('turbo ls', () => send({ type: 'verify', kind: 'ls' }), { secondary: true, icon: 'list-tree', disabled }),
      btn('turbo run --dry', () => send({ type: 'verify', kind: 'dry' }), { secondary: true, icon: 'debug-alt', disabled }),
    ],
    s.verifyOutput ? h('details', { class: 'mg-verify-out' }, h('summary', null, s.verifyCommand ?? 'Output'), h('pre', null, s.verifyOutput)) : null,
  );
}

export function apply(m: ViewModel): HTMLElement {
  const s = m.state;
  const sel = s.codemods.filter((c) => c.selected);
  const pending = sel.filter((c) => !c.done);
  const dirtyBlocked = m.git.status === 'dirty' && !s.force;
  const done = (!sel.length || s.applyStatus === 'succeeded') && s.installStatus === 'succeeded';
  const finishDisabled = !!m.busy || (s.applyStatus === 'idle' && s.installStatus === 'idle' && sel.length > 0);

  return h(
    'div',
    null,
    dirtyBlocked && pending.length
      ? h(
          'div',
          { class: 'mg-callout warning' },
          icon('warning'),
          h(
            'div',
            null,
            'The git working tree has uncommitted changes. Commit/stash them or enable ',
            h(
              'a',
              {
                href: '#',
                onclick: (e: Event) => {
                  e.preventDefault();
                  goto('overview');
                },
              },
              'Force',
            ),
            ' on the Overview step.',
          ),
        )
      : null,
    h('section', { class: 'tc-card mg-apply' }, codemodsStep(m, sel, pending, dirtyBlocked), installStep(m, sel), verifyStep(m)),
    footer(
      btn('Back', () => goto('preview'), { secondary: true, icon: 'arrow-left' }),
      h('span', { class: 'spacer' }),
      btn(done ? 'Finish' : 'Finish Anyway', () => send({ type: 'finish' }), { icon: 'pass', secondary: !done, disabled: finishDisabled }),
    ),
  );
}

function summaryStatsLine(m: ViewModel, sel: CodemodEntry[]): string {
  const s = m.state;
  const applied = sel.filter((c) => c.status === 'applied').length;
  const noChanges = sel.filter((c) => c.status === 'no-changes').length;
  const failed = sel.filter((c) => c.status === 'failed').length;
  const parts = [
    `${applied} codemod${applied === 1 ? '' : 's'} changed files`,
    `${noChanges} had nothing to change`,
    ...(failed ? [`${failed} failed`] : []),
    `turbo ${s.installStatus === 'succeeded' ? `${m.versions.installed ?? m.targetVersion} installed` : 'not updated'}`,
    ...(s.verifyStatus === 'succeeded' ? ['verified'] : s.verifyStatus === 'failed' ? ['verification failed'] : []),
  ];
  return parts.join(' · ');
}

function changedFilesCard(files: string[]): HTMLElement {
  return h(
    'section',
    { class: 'tc-card' },
    h('div', { class: 'tc-row mg-card-head' }, h('h2', null, icon('git-compare'), ` Changed files (${files.length})`), h('span', { class: 'spacer' }), btn('Open Source Control', () => send({ type: 'openScm' }), { icon: 'source-control' })),
    files.length
      ? h(
          'ul',
          { class: 'mg-changed mono' },
          files.map((f) =>
            h(
              'li',
              null,
              h(
                'a',
                {
                  href: '#',
                  onclick: (e: Event) => {
                    e.preventDefault();
                    send({ type: 'openRepoFile', path: f });
                  },
                },
                icon('file'),
                ' ',
                f,
              ),
            ),
          ),
        )
      : h('div', { class: 'tc-muted' }, 'No changed files detected.'),
    h(
      'div',
      { class: 'mg-callout info' },
      icon('info'),
      h(
        'div',
        null,
        h('strong', null, 'Review before committing. '),
        'To undo everything, discard the changes in Source Control or run ',
        h('code', null, 'git restore . && git clean -fd'),
        ' (careful: this also discards your own uncommitted work), then reinstall dependencies.',
      ),
    ),
  );
}

export function summary(m: ViewModel): HTMLElement {
  const s = m.state;
  const sel = s.codemods.filter((c) => c.selected);
  const ok = !sel.some((c) => c.status === 'failed') && s.installStatus === 'succeeded';
  const notesUrl = m.releaseNotesUrl;

  return h(
    'div',
    null,
    h(
      'section',
      { class: `tc-card mg-summary ${ok ? 'ok' : 'partial'}` },
      h('div', { class: 'mg-summary-icon' }, icon(ok ? 'pass-filled' : 'warning')),
      h('div', null, h('h2', null, ok ? `Migrated to Turborepo ${m.targetVersion}` : 'Migration incomplete'), h('div', { class: 'tc-muted' }, summaryStatsLine(m, sel))),
    ),
    changedFilesCard(s.changedFiles ?? []),
    h('section', { class: 'tc-card' }, h('h2', null, icon('checklist'), ' Codemods'), sel.length ? codemodStatusList(sel, false) : h('div', { class: 'tc-muted' }, 'No codemods were run.')),
    footer(
      btn('Back', () => goto('apply'), { secondary: true, icon: 'arrow-left' }),
      h('span', { class: 'spacer' }),
      notesUrl ? btn('Release Notes', () => openExternal(notesUrl), { secondary: true, icon: 'link-external' }) : null,
      btn('New Migration', () => send({ type: 'reset' }), { icon: 'add', secondary: true }),
    ),
  );
}

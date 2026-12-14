// Step 1: Overview (current version detection, target version picker, git status).
import type { ViewModel } from '../../features/migrate/protocol';
import { h, icon } from '../shared/vscode';
import { btn, canContinue, footer, goto, link, md, send } from './ui';

function kvRow(label: string, value: Node | string | null | undefined, hint?: string): HTMLElement {
  return h(
    'tr',
    null,
    h('th', null, label),
    h('td', null, value ?? h('span', { class: 'tc-muted' }, 'not found'), hint ? h('div', { class: 'tc-muted mg-hint' }, hint) : null),
  );
}

function fromHint(fromOverride: string | undefined, fromVersion: string | undefined): string {
  if (fromOverride) return 'Override (clear to use the detected version)';
  if (fromVersion) return `Detected ${fromVersion}; type to override (like --from)`;
  return 'Could not detect the current version: enter it';
}

function currentVersionCard(m: ViewModel): HTMLElement {
  const s = m.state;
  const v = m.versions;
  const locked = s.applyStatus !== 'idle';
  const formatBadge = v.usesPipeline
    ? h('span', { class: 'tc-badge warning' }, icon('warning'), 'Turborepo 1.x (pipeline)')
    : h('span', { class: 'tc-badge success' }, icon('check'), 'Turborepo 2.x (tasks)');
  const schemaVal = v.schemaUrl
    ? h('span', null, h('code', null, v.schemaLabel ?? ''), ' ', h('span', { class: 'tc-muted mono mg-small' }, v.schemaUrl))
    : null;

  return h(
    'section',
    { class: 'tc-card' },
    h('h2', null, icon('versions'), ' Current version'),
    h(
      'table',
      { class: 'tc-table mg-kv' },
      kvRow('Installed', v.installed ? h('code', null, v.installed) : null, 'node_modules/turbo/package.json'),
      kvRow('CLI', v.cli ? h('code', null, v.cli) : null, v.cliSource ? `turbo --version (${v.cliSource})` : 'No local or global turbo binary found'),
      kvRow('Declared', v.declared ? h('code', null, v.declared) : null, v.declaredIn ? `root package.json ${v.declaredIn}` : 'turbo is not listed in the root package.json'),
      kvRow('turbo.json $schema', schemaVal),
      kvRow('Config format', formatBadge),
    ),
    v.legacyFindings.length
      ? h('div', { class: 'mg-callout warning' }, icon('warning'), h('div', null, h('strong', null, 'Legacy configuration detected'), h('ul', null, v.legacyFindings.map((f) => h('li', null, md(f.message))))))
      : null,
    h(
      'div',
      { class: 'mg-from' },
      h('label', { for: 'from' }, 'Migrate from'),
      h('input', {
        id: 'from',
        type: 'text',
        class: 'mono',
        placeholder: s.fromVersion ?? 'e.g. 1.13.4',
        value: s.fromOverride ?? '',
        disabled: locked,
        onchange: (e: Event) => send({ type: 'setFrom', version: (e.target as HTMLInputElement).value }),
      }),
      h('span', { class: 'tc-muted mg-hint' }, fromHint(s.fromOverride, s.fromVersion)),
    ),
  );
}

function upgradeKindBadge(kind: ViewModel['upgradeKind']): HTMLElement | null {
  if (kind === 'major') return h('span', { class: 'tc-badge warning' }, icon('warning'), 'Major upgrade');
  if (kind === 'none') return h('span', { class: 'tc-badge success' }, icon('check'), 'Already on this version');
  if (kind === 'downgrade') return h('span', { class: 'tc-badge error' }, icon('arrow-down'), 'Downgrade');
  if (kind !== 'unknown') return h('span', { class: 'tc-badge' }, `${kind} upgrade`);
  return null;
}

function targetPickerBody(m: ViewModel, locked: boolean): Node {
  const s = m.state;
  const r = m.registry;
  if (r.status === 'loading') return h('div', { class: 'tc-muted' }, icon('loading', 'codicon-modifier-spin'), ' Fetching versions from npm…');
  if (r.status === 'error') {
    return h(
      'div',
      null,
      h('div', { class: 'mg-callout error' }, icon('error'), h('div', null, h('strong', null, 'Could not fetch turbo versions from npm.'), h('div', { class: 'mono mg-small' }, r.error ?? ''))),
      h(
        'div',
        { class: 'mg-from' },
        h('label', { for: 'manual' }, 'Target version'),
        h('input', {
          id: 'manual',
          type: 'text',
          class: 'mono',
          placeholder: 'e.g. 2.5.0',
          value: s.specificVersion ?? '',
          onchange: (e: Event) => send({ type: 'setTarget', choice: 'specific', version: (e.target as HTMLInputElement).value }),
        }),
        btn('Retry', () => send({ type: 'refresh' }), { secondary: true, icon: 'refresh' }),
      ),
    );
  }

  const radio = (choice: 'latest' | 'canary' | 'specific', label: string, extra: Node | string | null) =>
    h(
      'label',
      { class: `mg-radio ${s.targetChoice === choice ? 'checked' : ''}` },
      h('input', { type: 'radio', name: 'target', checked: s.targetChoice === choice, disabled: locked, onchange: () => send({ type: 'setTarget', choice }) }),
      h('span', { class: 'mg-radio-label' }, label),
      extra,
    );

  const select = h(
    'select',
    { disabled: locked, onchange: (e: Event) => send({ type: 'setTarget', choice: 'specific', version: (e.target as HTMLSelectElement).value }) },
    r.groups.map((g) => h('optgroup', { label: g.label }, g.versions.map((ver) => h('option', { value: ver, selected: ver === s.specificVersion }, ver + (ver === r.latest ? '  (latest)' : ''))))),
    s.includePrereleases && r.prereleases.length
      ? h('optgroup', { label: 'Prereleases' }, r.prereleases.map((ver) => h('option', { value: ver, selected: ver === s.specificVersion }, ver)))
      : null,
  );

  return h(
    'div',
    { class: 'mg-targets' },
    radio('latest', 'Latest', r.latest ? h('code', null, r.latest) : null),
    radio('canary', 'Canary', r.canary ? h('code', null, r.canary) : h('span', { class: 'tc-muted' }, 'none')),
    radio(
      'specific',
      'Specific version',
      h(
        'span',
        { class: 'mg-specific' },
        select,
        h(
          'label',
          { class: 'mg-check' },
          h('input', { type: 'checkbox', checked: s.includePrereleases, disabled: locked, onchange: (e: Event) => send({ type: 'setPrereleases', on: (e.target as HTMLInputElement).checked }) }),
          'Show prereleases',
        ),
      ),
    ),
  );
}

function targetCard(m: ViewModel): HTMLElement {
  const locked = m.state.applyStatus !== 'idle';
  return h(
    'section',
    { class: 'tc-card' },
    h('h2', null, icon('target'), ' Target version'),
    locked ? h('div', { class: 'tc-muted mg-hint' }, icon('lock'), ' The target is locked because codemods were already applied. Use Start Over to change it.') : null,
    targetPickerBody(m, locked),
    m.targetVersion
      ? h(
          'div',
          { class: 'mg-target-summary' },
          h('span', { class: 'mono' }, m.effectiveFrom ?? '?'),
          icon('arrow-right'),
          h('span', { class: 'mono' }, m.targetVersion),
          upgradeKindBadge(m.upgradeKind),
          h('span', { class: 'spacer' }),
          m.releaseNotesUrl ? link('Release notes', m.releaseNotesUrl) : null,
          m.blogUrl ? link('Blog', m.blogUrl) : null,
          link('Upgrade guide', m.upgradeGuideUrl),
          link('All releases', m.releasesUrl),
        )
      : null,
  );
}

function gitCardBody(m: ViewModel): Node {
  const g = m.git;
  if (g.status === 'loading') return h('div', { class: 'tc-muted' }, icon('loading', 'codicon-modifier-spin'), ' Checking git status…');
  if (g.status === 'clean') {
    return h(
      'div',
      { class: 'mg-callout success' },
      icon('pass'),
      h('div', null, h('strong', null, 'Working tree is clean.'), g.branch ? h('div', { class: 'tc-muted' }, `On branch ${g.branch}. All codemod changes can be reviewed and undone with git.`) : null),
    );
  }
  if (g.status === 'not-a-repo' || g.status === 'unavailable') {
    const title = g.status === 'not-a-repo' ? 'Not a git repository.' : 'git is not available.';
    return h('div', { class: 'mg-callout warning' }, icon('warning'), h('div', null, h('strong', null, title), h('div', null, 'Codemods modify files in place and cannot be undone automatically. Make a backup first.')));
  }
  return h(
    'div',
    null,
    h(
      'div',
      { class: 'mg-callout warning' },
      icon('warning'),
      h('div', null, h('strong', null, `Working tree has ${g.files.length} uncommitted change${g.files.length === 1 ? '' : 's'}.`), h('div', null, 'Commit or stash them first so the migration can be reviewed and undone cleanly.')),
    ),
    h(
      'ul',
      { class: 'mg-git-files mono' },
      g.files.slice(0, 15).map((f) => h('li', null, h('span', { class: 'mg-git-code' }, f.code.trim() || '??'), f.path)),
      g.files.length > 15 ? h('li', { class: 'tc-muted' }, `…and ${g.files.length - 15} more`) : null,
    ),
    h(
      'div',
      { class: 'tc-row' },
      h(
        'label',
        { class: 'mg-check' },
        h('input', { type: 'checkbox', checked: m.state.force, onchange: (e: Event) => send({ type: 'setForce', on: (e.target as HTMLInputElement).checked }) }),
        h('span', null, h('strong', null, 'Force'), ' — skip the git check and run codemods anyway'),
      ),
      h('span', { class: 'spacer' }),
      btn('Open Source Control', () => send({ type: 'openScm' }), { secondary: true, icon: 'source-control' }),
      btn('Re-check', () => send({ type: 'refresh' }), { secondary: true, icon: 'refresh' }),
    ),
  );
}

export function overview(m: ViewModel): HTMLElement {
  return h(
    'div',
    null,
    currentVersionCard(m),
    targetCard(m),
    h('section', { class: 'tc-card' }, h('h2', null, icon('source-control'), ' Git status'), gitCardBody(m)),
    footer(h('span', { class: 'spacer' }), btn('Next: Review Codemods', () => goto('plan'), { icon: 'arrow-right', disabled: !!m.busy || !canContinue(m) })),
  );
}

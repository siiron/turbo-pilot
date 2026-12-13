// Migrate wizard webview (viewType turboPilot.migrate).
import { h, icon, onMessage, openExternal, post, ready } from '../shared/vscode';
import './style.css';
import type { ApplyLogLine, CodemodEntry, CodemodStatus, FileChange, HostMessage, StepStatus, ViewModel, WebviewMessage, WizardStep } from '../../features/migrate/protocol';
import { WIZARD_STEPS } from '../../features/migrate/protocol';

const root = document.getElementById('root')!;
let model: ViewModel | undefined;
let busy: string | undefined;
let logEl: HTMLElement | undefined;
let logOpen = true;

const send = (m: WebviewMessage) => post(m);

onMessage<HostMessage>((msg) => {
  if (msg.type === 'model') {
    model = msg.model;
    busy = msg.model.busy;
    render();
  } else if (msg.type === 'busy') {
    busy = msg.busy;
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

// ---------------------------------------------------------------------------------------------

function render() {
  const scrollY = window.scrollY;
  root.replaceChildren(model ? page(model) : loading('Loading migration assistant…'));
  window.scrollTo(0, scrollY);
}

function loading(text: string) {
  return h('div', { class: 'tc-empty' }, h('div', { class: 'mg-loading' }, icon('loading', 'codicon-modifier-spin'), ' ', text));
}

function btn(label: string, onclick: () => void, opts: { icon?: string; secondary?: boolean; disabled?: boolean; title?: string } = {}) {
  return h(
    'button',
    { class: `tc-btn${opts.secondary ? ' secondary' : ''}`, onclick, disabled: !!opts.disabled, title: opts.title },
    opts.icon ? icon(opts.icon) : null,
    label,
  );
}

function iconBtn(name: string, title: string, onclick: () => void, disabled = false) {
  const handler = (e: Event) => {
    // Buttons can live inside <summary>: do not toggle the <details>.
    e.preventDefault();
    e.stopPropagation();
    onclick();
  };
  return h('button', { class: 'mg-icon-btn', title, 'aria-label': title, onclick: handler, disabled }, icon(name));
}

function link(label: string, url: string, iconName = 'link-external') {
  return h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), openExternal(url)), class: 'mg-link' }, label, ' ', icon(iconName, 'mg-link-icon'));
}

function pill(status: CodemodStatus | StepStatus) {
  const map: Record<string, [string, string, string]> = {
    pending: ['Pending', '', 'circle-large-outline'],
    idle: ['Not started', '', 'circle-large-outline'],
    running: ['Running', 'running', 'loading'],
    'no-changes': ['No changes', 'neutral', 'dash'],
    previewed: ['Changes previewed', 'info', 'eye'],
    applied: ['Applied', 'success', 'check'],
    succeeded: ['Done', 'success', 'check'],
    failed: ['Failed', 'error', 'error'],
    skipped: ['Skipped', '', 'debug-step-over'],
  };
  const [label, cls, ic] = map[status] ?? [status, '', 'circle'];
  return h('span', { class: `mg-pill ${cls}` }, icon(ic, status === 'running' ? 'codicon-modifier-spin' : ''), label);
}

function md(text: string) {
  // Render `code` spans from codemod descriptions.
  const out = h('span');
  text.split(/(`[^`]+`)/).forEach((part) => out.append(part.startsWith('`') && part.endsWith('`') ? h('code', null, part.slice(1, -1)) : part));
  return out;
}

// ---------------------------------------------------------------------------------------------

function page(m: ViewModel) {
  const s = m.state;
  return h(
    'div',
    { class: 'tc-page mg-page' },
    header(m),
    stepper(m),
    m.busy ? busyBar(m.busy) : null,
    h('div', { class: 'mg-content' }, s.step === 'overview' ? overview(m) : s.step === 'plan' ? plan(m) : s.step === 'preview' ? preview(m) : s.step === 'apply' ? apply(m) : summary(m)),
    s.step !== 'overview' || s.log.length ? logPanel(m) : null,
  );
}

function header(m: ViewModel) {
  const s = m.state;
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
    iconBtn('refresh', 'Refresh versions, git status and codemods', () => send({ type: 'refresh' }), !!busy),
    btn('Start Over', () => send({ type: 'reset' }), { icon: 'discard', secondary: true, disabled: !!busy }),
  );
}

function stepper(m: ViewModel) {
  const cur = WIZARD_STEPS.findIndex((x) => x.id === m.state.step);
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

function busyBar(label: string) {
  return h(
    'div',
    { class: 'mg-busy' },
    h('div', { class: 'mg-progress' }),
    h('div', { class: 'mg-busy-row' }, icon('loading', 'codicon-modifier-spin'), h('span', null, label), h('span', { class: 'spacer' }), btn('Cancel', () => send({ type: 'cancel' }), { secondary: true, icon: 'close' })),
  );
}

function footer(...children: Array<HTMLElement | null>) {
  return h('div', { class: 'mg-footer' }, ...children);
}

function goto(step: WizardStep) {
  send({ type: 'goto', step });
}

// ---------------------------------------------------------------------------------------------
// Step 1: Overview

function overview(m: ViewModel) {
  const s = m.state;
  const v = m.versions;
  const locked = s.applyStatus !== 'idle';
  const row = (label: string, value: Node | string | null | undefined, hint?: string) =>
    h('tr', null, h('th', null, label), h('td', null, value ?? h('span', { class: 'tc-muted' }, 'not found'), hint ? h('div', { class: 'tc-muted mg-hint' }, hint) : null));

  const current = h(
    'section',
    { class: 'tc-card' },
    h('h2', null, icon('versions'), ' Current version'),
    h(
      'table',
      { class: 'tc-table mg-kv' },
      row('Installed', v.installed ? h('code', null, v.installed) : null, 'node_modules/turbo/package.json'),
      row('CLI', v.cli ? h('code', null, v.cli) : null, v.cliSource ? `turbo --version (${v.cliSource})` : 'No local or global turbo binary found'),
      row('Declared', v.declared ? h('code', null, v.declared) : null, v.declaredIn ? `root package.json ${v.declaredIn}` : 'turbo is not listed in the root package.json'),
      row('turbo.json $schema', v.schemaUrl ? h('span', null, h('code', null, v.schemaLabel ?? ''), ' ', h('span', { class: 'tc-muted mono mg-small' }, v.schemaUrl)) : null),
      row('Config format', v.usesPipeline ? h('span', { class: 'tc-badge warning' }, icon('warning'), 'Turborepo 1.x (pipeline)') : h('span', { class: 'tc-badge success' }, icon('check'), 'Turborepo 2.x (tasks)')),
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
      h('span', { class: 'tc-muted mg-hint' }, s.fromOverride ? 'Override (clear to use the detected version)' : s.fromVersion ? `Detected ${s.fromVersion}; type to override (like --from)` : 'Could not detect the current version: enter it'),
    ),
  );

  return h('div', null, current, targetCard(m), gitCard(m), footer(h('span', { class: 'spacer' }), btn('Next: Review Codemods', () => goto('plan'), { icon: 'arrow-right', disabled: !!busy || !canContinue(m) })));
}

function canContinue(m: ViewModel) {
  if (!m.targetVersion || !m.effectiveFrom) return false;
  if (m.git.status === 'dirty' && !m.state.force && m.state.applyStatus === 'idle') return false;
  return true;
}

function targetCard(m: ViewModel) {
  const s = m.state;
  const r = m.registry;
  const locked = s.applyStatus !== 'idle';
  const radio = (choice: 'latest' | 'canary' | 'specific', label: string, extra: Node | string | null) =>
    h(
      'label',
      { class: `mg-radio ${s.targetChoice === choice ? 'checked' : ''}` },
      h('input', { type: 'radio', name: 'target', checked: s.targetChoice === choice, disabled: locked || r.status !== 'ok', onchange: () => send({ type: 'setTarget', choice }) }),
      h('span', { class: 'mg-radio-label' }, label),
      extra,
    );

  let body: Node;
  if (r.status === 'loading') body = h('div', { class: 'tc-muted' }, icon('loading', 'codicon-modifier-spin'), ' Fetching versions from npm…');
  else if (r.status === 'error')
    body = h(
      'div',
      null,
      h('div', { class: 'mg-callout error' }, icon('error'), h('div', null, h('strong', null, 'Could not fetch turbo versions from npm.'), h('div', { class: 'mono mg-small' }, r.error ?? ''))),
      h(
        'div',
        { class: 'mg-from' },
        h('label', { for: 'manual' }, 'Target version'),
        h('input', { id: 'manual', type: 'text', class: 'mono', placeholder: 'e.g. 2.5.0', value: s.specificVersion ?? '', onchange: (e: Event) => send({ type: 'setTarget', choice: 'specific', version: (e.target as HTMLInputElement).value }) }),
        btn('Retry', () => send({ type: 'refresh' }), { secondary: true, icon: 'refresh' }),
      ),
    );
  else {
    const select = h(
      'select',
      { disabled: locked, onchange: (e: Event) => send({ type: 'setTarget', choice: 'specific', version: (e.target as HTMLSelectElement).value }) },
      r.groups.map((g) => h('optgroup', { label: g.label }, g.versions.map((ver) => h('option', { value: ver, selected: ver === s.specificVersion }, ver + (ver === r.latest ? '  (latest)' : ''))))),
      s.includePrereleases && r.prereleases.length
        ? h('optgroup', { label: 'Prereleases' }, r.prereleases.map((ver) => h('option', { value: ver, selected: ver === s.specificVersion }, ver)))
        : null,
    );
    body = h(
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

  const kind = m.upgradeKind;
  const kindBadge =
    kind === 'major'
      ? h('span', { class: 'tc-badge warning' }, icon('warning'), 'Major upgrade')
      : kind === 'none'
        ? h('span', { class: 'tc-badge success' }, icon('check'), 'Already on this version')
        : kind === 'downgrade'
          ? h('span', { class: 'tc-badge error' }, icon('arrow-down'), 'Downgrade')
          : kind !== 'unknown'
            ? h('span', { class: 'tc-badge' }, `${kind} upgrade`)
            : null;

  return h(
    'section',
    { class: 'tc-card' },
    h('h2', null, icon('target'), ' Target version'),
    locked ? h('div', { class: 'tc-muted mg-hint' }, icon('lock'), ' The target is locked because codemods were already applied. Use Start Over to change it.') : null,
    body,
    m.targetVersion
      ? h(
          'div',
          { class: 'mg-target-summary' },
          h('span', { class: 'mono' }, m.effectiveFrom ?? '?'),
          icon('arrow-right'),
          h('span', { class: 'mono' }, m.targetVersion),
          kindBadge,
          h('span', { class: 'spacer' }),
          m.releaseNotesUrl ? link('Release notes', m.releaseNotesUrl) : null,
          m.blogUrl ? link('Blog', m.blogUrl) : null,
          link('Upgrade guide', m.upgradeGuideUrl),
          link('All releases', m.releasesUrl),
        )
      : null,
  );
}

function gitCard(m: ViewModel) {
  const g = m.git;
  const s = m.state;
  let body: Node;
  if (g.status === 'loading') body = h('div', { class: 'tc-muted' }, icon('loading', 'codicon-modifier-spin'), ' Checking git status…');
  else if (g.status === 'clean') body = h('div', { class: 'mg-callout success' }, icon('pass'), h('div', null, h('strong', null, 'Working tree is clean.'), g.branch ? h('div', { class: 'tc-muted' }, `On branch ${g.branch}. All codemod changes can be reviewed and undone with git.`) : null));
  else if (g.status === 'not-a-repo' || g.status === 'unavailable')
    body = h(
      'div',
      { class: 'mg-callout warning' },
      icon('warning'),
      h('div', null, h('strong', null, g.status === 'not-a-repo' ? 'Not a git repository.' : 'git is not available.'), h('div', null, 'Codemods modify files in place and cannot be undone automatically. Make a backup first.')),
    );
  else
    body = h(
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
          h('input', { type: 'checkbox', checked: s.force, onchange: (e: Event) => send({ type: 'setForce', on: (e.target as HTMLInputElement).checked }) }),
          h('span', null, h('strong', null, 'Force'), ' — skip the git check and run codemods anyway'),
        ),
        h('span', { class: 'spacer' }),
        btn('Open Source Control', () => send({ type: 'openScm' }), { secondary: true, icon: 'source-control' }),
        btn('Re-check', () => send({ type: 'refresh' }), { secondary: true, icon: 'refresh' }),
      ),
    );
  return h('section', { class: 'tc-card' }, h('h2', null, icon('source-control'), ' Git status'), body);
}

// ---------------------------------------------------------------------------------------------
// Step 2: Plan

function catalogNote(m: ViewModel) {
  const s = m.state;
  if (s.catalogSource === 'loading') return h('span', { class: 'tc-muted' }, icon('loading', 'codicon-modifier-spin'), ' Loading codemods from @turbo/codemod…');
  if (s.catalogSource === 'live') return h('span', { class: 'tc-muted' }, icon('package'), ` @turbo/codemod ${s.codemodPackageVersion ?? ''}`);
  return h('span', { class: 'tc-muted', title: 'Could not download @turbo/codemod; showing the bundled list.' }, icon('debug-disconnect'), ' bundled codemod list (offline)');
}

function plan(m: ViewModel) {
  const s = m.state;
  const list = s.codemods;
  const selected = list.filter((c) => c.selected);
  const locked = s.applyStatus === 'running';
  let body: Node;
  if (s.catalogSource === 'loading' && !list.length) body = loading('Loading codemods…');
  else if (!list.length)
    body = h(
      'div',
      { class: 'tc-empty mg-empty' },
      icon('pass', 'mg-empty-icon'),
      h('h3', null, 'No codemods needed'),
      h('div', null, `No @turbo/codemod transforms apply between ${m.effectiveFrom ?? '?'} and ${m.targetVersion ?? '?'}.`),
      h('div', null, 'You can go straight to updating the turbo package.'),
    );
  else
    body = h(
      'table',
      { class: 'tc-table mg-codemods' },
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          h('th', { class: 'mg-col-check' }, h('input', { type: 'checkbox', title: 'Select all', checked: selected.length === list.length, disabled: locked, onchange: (e: Event) => send({ type: 'selectAll', on: (e.target as HTMLInputElement).checked }) })),
          h('th', null, 'Codemod'),
          h('th', null, 'Introduced'),
          h('th', null, 'Status'),
          h('th', { class: 'mg-col-actions' }, ''),
        ),
      ),
      h('tbody', null, list.map((c) => codemodRow(m, c))),
    );

  return h(
    'div',
    null,
    h(
      'section',
      { class: 'tc-card' },
      h(
        'div',
        { class: 'tc-row mg-card-head' },
        h('h2', null, icon('checklist'), ` Codemods (${selected.length}/${list.length} selected)`),
        h('span', { class: 'spacer' }),
        catalogNote(m),
      ),
      h('p', { class: 'tc-muted' }, 'These transforms from ', h('code', null, '@turbo/codemod'), ` apply when upgrading ${m.effectiveFrom ?? '?'} → ${m.targetVersion ?? '?'}. Idempotent transforms from the whole current major are included when crossing majors, matching `, h('code', null, 'codemod migrate'), '.'),
      body,
    ),
    footer(
      btn('Back', () => goto('overview'), { secondary: true, icon: 'arrow-left' }),
      h('span', { class: 'spacer' }),
      list.length ? btn('Skip Preview', () => goto('apply'), { secondary: true, disabled: !!busy }) : null,
      list.length
        ? btn('Next: Preview Changes', () => (goto('preview'), s.previewStatus === 'idle' && selected.length ? send({ type: 'dryRun' }) : undefined), { icon: 'arrow-right', disabled: !!busy || !selected.length })
        : btn('Next: Update turbo', () => goto('apply'), { icon: 'arrow-right', disabled: !!busy }),
    ),
  );
}

function codemodRow(m: ViewModel, c: CodemodEntry) {
  const applied = !!c.done;
  return h(
    'tr',
    { class: c.selected ? '' : 'mg-unselected' },
    h('td', { class: 'mg-col-check' }, h('input', { type: 'checkbox', checked: c.selected, disabled: applied || !!busy, onchange: (e: Event) => send({ type: 'toggleCodemod', name: c.name, on: (e.target as HTMLInputElement).checked }) })),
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
      iconBtn('debug-alt', 'Dry run (preview this codemod and the selected ones before it)', () => send({ type: 'dryRun', name: c.name }), !!busy || applied),
      h('a', { href: '#', class: 'mg-icon-btn', title: 'Documentation', onclick: (e: Event) => (e.preventDefault(), openExternal(c.docsUrl)) }, icon('book')),
    ),
  );
}

function fileChip(name: string | undefined, f: FileChange, diffable: boolean) {
  return h(
    'button',
    {
      class: 'mg-file-chip',
      title: diffable ? 'Open diff' : 'Open file',
      onclick: () => (diffable ? send({ type: 'openDiff', name, path: f.path }) : send({ type: 'openRepoFile', path: f.path })),
    },
    icon(f.kind === 'created' ? 'diff-added' : f.kind === 'deleted' ? 'diff-removed' : 'diff-modified'),
    h('span', { class: 'mono' }, f.path),
    h('span', { class: 'mg-add' }, `+${f.additions}`),
    h('span', { class: 'mg-del' }, `−${f.deletions}`),
  );
}

// ---------------------------------------------------------------------------------------------
// Step 3: Preview

function preview(m: ViewModel) {
  const s = m.state;
  const sel = s.codemods.filter((c) => c.selected);
  let body: Node;
  if (!sel.length) body = h('div', { class: 'tc-empty' }, 'No codemods selected.');
  else if (s.previewStatus === 'idle' && !sel.some((c) => c.status === 'previewed' || c.status === 'no-changes'))
    body = h(
      'div',
      { class: 'tc-empty mg-empty' },
      icon('diff', 'mg-empty-icon'),
      h('h3', null, 'Preview the changes'),
      h('div', null, 'Runs the selected codemods on a temporary copy of your config files. Nothing in your repo is modified.'),
      h('div', { class: 'mg-empty-actions' }, btn('Run Dry Run', () => send({ type: 'dryRun' }), { icon: 'debug-alt', disabled: !!busy })),
    );
  else {
    const combined = s.combined;
    body = h(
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
      h(
        'div',
        { class: 'mg-steps' },
        sel.map((c) =>
          h(
            'div',
            { class: 'mg-step-card' },
            h('div', { class: 'tc-row' }, h('span', { class: 'mono mg-codemod-name' }, c.name), h('span', { class: 'spacer' }), pill(c.status), iconBtn('debug-alt', 'Dry run again', () => send({ type: 'dryRun', name: c.name }), !!busy || !!c.done)),
            c.files?.length
              ? h('div', { class: 'mg-files' }, c.files.map((f) => fileChip(c.name, f, c.status === 'previewed')))
              : c.status === 'no-changes'
                ? h('div', { class: 'tc-muted' }, 'Nothing to change.')
                : null,
            c.error ? h('div', { class: 'mg-error mono' }, c.error) : null,
          ),
        ),
      ),
    );
  }
  return h(
    'div',
    null,
    h(
      'section',
      { class: 'tc-card' },
      h('div', { class: 'tc-row mg-card-head' }, h('h2', null, icon('diff'), ' Preview'), h('span', { class: 'spacer' }), sel.length ? btn('Dry Run All Selected', () => send({ type: 'dryRun' }), { secondary: true, icon: 'debug-alt', disabled: !!busy }) : null),
      body,
    ),
    footer(btn('Back', () => goto('plan'), { secondary: true, icon: 'arrow-left' }), h('span', { class: 'spacer' }), btn('Next: Apply', () => goto('apply'), { icon: 'arrow-right', disabled: !!busy })),
  );
}

// ---------------------------------------------------------------------------------------------
// Step 4: Apply

function stepRow(n: number, title: string, status: StepStatus, desc: Node | string, actions: Array<HTMLElement | null>, extra?: Node | null) {
  return h(
    'div',
    { class: `mg-apply-step ${status}` },
    h('div', { class: 'mg-apply-num' }, status === 'succeeded' ? icon('check') : status === 'failed' ? icon('error') : status === 'running' ? icon('loading', 'codicon-modifier-spin') : String(n)),
    h('div', { class: 'mg-apply-body' }, h('div', { class: 'tc-row' }, h('h3', null, title), pill(status)), h('div', { class: 'tc-muted' }, desc), extra ?? null, h('div', { class: 'tc-row mg-apply-actions' }, ...actions)),
  );
}

function apply(m: ViewModel) {
  const s = m.state;
  const sel = s.codemods.filter((c) => c.selected);
  const pending = sel.filter((c) => !c.done);
  const dirtyBlocked = m.git.status === 'dirty' && !s.force;
  const codemodStatus: StepStatus = !sel.length ? 'succeeded' : s.applyStatus;
  const codemods = stepRow(
    1,
    'Apply codemods',
    codemodStatus,
    sel.length ? `Runs ${sel.length} selected codemod${sel.length === 1 ? '' : 's'} on your repository, one by one.` : 'No codemods selected.',
    [
      sel.length
        ? btn(pending.length ? `Apply ${pending.length} Codemod${pending.length === 1 ? '' : 's'}` : 'All Applied', () => send({ type: 'apply' }), {
            icon: 'run-all',
            disabled: !!busy || !pending.length || dirtyBlocked,
            title: dirtyBlocked ? 'The git working tree is dirty. Enable "Force" on the Overview step.' : undefined,
          })
        : null,
    ],
    sel.length ? codemodStatusList(sel, true) : null,
  );
  const canInstall = !busy && (!sel.length || s.applyStatus === 'succeeded') && !!m.installCommand;
  const install = stepRow(
    2,
    `Update turbo to ${m.targetVersion ?? '?'}`,
    s.installStatus,
    h('span', null, 'Installs the new version with your package manager: ', h('code', null, m.installCommand ?? '—')),
    [
      btn(s.installStatus === 'succeeded' ? 'Reinstall' : 'Update turbo', () => send({ type: 'install' }), {
        icon: 'cloud-download',
        disabled: !canInstall,
        secondary: s.installStatus === 'succeeded',
        title: !canInstall && sel.length && s.applyStatus !== 'succeeded' ? 'Apply the codemods first' : undefined,
      }),
    ],
    s.installError ? h('div', { class: 'mg-error mono' }, s.installError) : null,
  );
  const verify = stepRow(
    3,
    'Verify (optional)',
    s.verifyStatus,
    'Ask the new turbo to load the migrated configuration.',
    [
      btn('turbo ls', () => send({ type: 'verify', kind: 'ls' }), { secondary: true, icon: 'list-tree', disabled: !!busy || s.installStatus !== 'succeeded' }),
      btn('turbo run --dry', () => send({ type: 'verify', kind: 'dry' }), { secondary: true, icon: 'debug-alt', disabled: !!busy || s.installStatus !== 'succeeded' }),
    ],
    s.verifyOutput ? h('details', { class: 'mg-verify-out' }, h('summary', null, s.verifyCommand ?? 'Output'), h('pre', null, s.verifyOutput)) : null,
  );
  const done = (!sel.length || s.applyStatus === 'succeeded') && s.installStatus === 'succeeded';
  return h(
    'div',
    null,
    dirtyBlocked && pending.length
      ? h('div', { class: 'mg-callout warning' }, icon('warning'), h('div', null, 'The git working tree has uncommitted changes. Commit/stash them or enable ', h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), goto('overview')) }, 'Force'), ' on the Overview step.'))
      : null,
    h('section', { class: 'tc-card mg-apply' }, codemods, install, verify),
    footer(
      btn('Back', () => goto('preview'), { secondary: true, icon: 'arrow-left' }),
      h('span', { class: 'spacer' }),
      btn(done ? 'Finish' : 'Finish Anyway', () => send({ type: 'finish' }), { icon: 'pass', secondary: !done, disabled: !!busy || (s.applyStatus === 'idle' && s.installStatus === 'idle' && sel.length > 0) }),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Step 5: Summary

function summary(m: ViewModel) {
  const s = m.state;
  const sel = s.codemods.filter((c) => c.selected);
  const applied = sel.filter((c) => c.status === 'applied');
  const failed = sel.filter((c) => c.status === 'failed');
  const ok = failed.length === 0 && s.installStatus === 'succeeded';
  const files = s.changedFiles ?? [];
  return h(
    'div',
    null,
    h(
      'section',
      { class: `tc-card mg-summary ${ok ? 'ok' : 'partial'}` },
      h('div', { class: 'mg-summary-icon' }, icon(ok ? 'pass-filled' : 'warning')),
      h(
        'div',
        null,
        h('h2', null, ok ? `Migrated to Turborepo ${m.targetVersion}` : 'Migration incomplete'),
        h(
          'div',
          { class: 'tc-muted' },
          `${applied.length} codemod${applied.length === 1 ? '' : 's'} changed files · ${sel.filter((c) => c.status === 'no-changes').length} had nothing to change`,
          failed.length ? ` · ${failed.length} failed` : '',
          ` · turbo ${s.installStatus === 'succeeded' ? `${m.versions.installed ?? m.targetVersion} installed` : 'not updated'}`,
          s.verifyStatus === 'succeeded' ? ' · verified' : s.verifyStatus === 'failed' ? ' · verification failed' : '',
        ),
      ),
    ),
    h(
      'section',
      { class: 'tc-card' },
      h('div', { class: 'tc-row mg-card-head' }, h('h2', null, icon('git-compare'), ` Changed files (${files.length})`), h('span', { class: 'spacer' }), btn('Open Source Control', () => send({ type: 'openScm' }), { icon: 'source-control' })),
      files.length
        ? h('ul', { class: 'mg-changed mono' }, files.map((f) => h('li', null, h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), send({ type: 'openRepoFile', path: f })) }, icon('file'), ' ', f))))
        : h('div', { class: 'tc-muted' }, 'No changed files detected.'),
      h(
        'div',
        { class: 'mg-callout info' },
        icon('info'),
        h('div', null, h('strong', null, 'Review before committing. '), 'To undo everything, discard the changes in Source Control or run ', h('code', null, 'git restore . && git clean -fd'), ' (careful: this also discards your own uncommitted work), then reinstall dependencies.'),
      ),
    ),
    h(
      'section',
      { class: 'tc-card' },
      h('h2', null, icon('checklist'), ' Codemods'),
      sel.length ? codemodStatusList(sel, false) : h('div', { class: 'tc-muted' }, 'No codemods were run.'),
    ),
    footer(btn('Back', () => goto('apply'), { secondary: true, icon: 'arrow-left' }), h('span', { class: 'spacer' }), m.releaseNotesUrl ? btn('Release Notes', () => openExternal(m.releaseNotesUrl!), { secondary: true, icon: 'link-external' }) : null, btn('New Migration', () => send({ type: 'reset' }), { icon: 'add', secondary: true })),
  );
}

function codemodFilesInline(c: CodemodEntry): HTMLElement | null {
  if (!c.files?.length || c.status !== 'applied') return null;
  return h('span', { class: 'mg-files-inline' }, c.files.map((f) => fileChip(undefined, f, false)));
}

function codemodStatusList(items: CodemodEntry[], showFiles: boolean) {
  return h(
    'ul',
    { class: 'mg-apply-list' },
    items.map((c) =>
      h(
        'li',
        null,
        pill(c.status),
        h('span', { class: 'mono' }, c.name),
        showFiles ? codemodFilesInline(c) : null,
        c.error ? h('div', { class: 'mg-error mono' }, c.error) : null,
      ),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Log

function appendLogLine(el: HTMLElement, line: ApplyLogLine, scroll: boolean) {
  const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
  el.querySelector('.mg-log-empty')?.remove();
  el.append(h('div', { class: `mg-log-line ${line.kind ?? ''}` }, line.text));
  if (scroll && atBottom) el.scrollTop = el.scrollHeight;
}

function logPanel(m: ViewModel) {
  const el = h('div', { class: 'tc-log mg-log', role: 'log', 'aria-live': 'polite' });
  for (const l of m.state.log) appendLogLine(el, l, false);
  logEl = el;
  requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
  const details = h(
    'details',
    { class: 'mg-log-panel', open: logOpen, ontoggle: (e: Event) => (logOpen = (e.target as HTMLDetailsElement).open) },
    h('summary', null, icon('output'), ` Output`, m.state.log.length ? h('span', { class: 'tc-badge mg-tiny' }, String(m.state.log.length)) : null, h('span', { class: 'spacer' }), iconBtn('clear-all', 'Clear output', () => send({ type: 'clearLog' }), !!busy)),
    el,
  );
  if (!m.state.log.length) el.append(h('div', { class: 'tc-muted mg-log-empty' }, 'Output from dry runs, codemods and installs appears here.'));
  return details;
}

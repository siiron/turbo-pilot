// Packages scope card and `--filter` builder for Run Options.
import { filterExpressions, type RunScope } from '../../features/taskRunner/runArgs';
import type { RunOptionsState } from '../../features/taskRunner/runOptionsProtocol';
import { h, icon } from '../shared/vscode';
import { packageHasAnyTask, type RunOptionsActions, type RunOptionsRefs, type RunOptionsViewState } from './state';
import { card, segmented } from './ui';

type FilterPkg = RunOptionsState['packages'][number];

function filterPackageRow(p: FilterPkg, s: RunOptionsViewState, countEl: HTMLElement, actions: RunOptionsActions): HTMLElement {
  const f = s.opts.filter;
  const cb = h('input', { type: 'checkbox', checked: f.packages.includes(p.name) }) as HTMLInputElement;
  cb.addEventListener('change', () => {
    f.packages = cb.checked ? [...f.packages, p.name] : f.packages.filter((x) => x !== p.name);
    countEl.textContent = `${f.packages.length} selected`;
    actions.renderPreview();
  });
  const active = !s.opts.tasks.length || packageHasAnyTask(p.scripts, s.opts.tasks);
  return h(
    'label',
    { class: `ro-pkg${active ? '' : ' dim'}`, title: active ? p.relativePath : 'None of the selected tasks has a script in this package' },
    cb,
    icon(p.isRoot ? 'root-folder' : 'package'),
    h('span', { class: 'ro-pkg-name' }, p.isRoot ? '// (root)' : p.name),
    h('span', { class: 'tc-muted ro-pkg-path' }, p.relativePath || '.'),
  );
}

function filterListInput(
  label: string,
  value: string[],
  placeholder: string,
  hint: string,
  set: (v: string[]) => void,
  actions: RunOptionsActions,
  multiline = false,
): HTMLElement {
  const input = (
    multiline
      ? h('textarea', { rows: 2, placeholder, spellcheck: 'false' })
      : h('input', { type: 'text', placeholder, spellcheck: 'false', list: label === 'Exclude packages' ? 'ro-pkg-names' : null })
  ) as HTMLInputElement;
  input.value = value.join(multiline ? '\n' : ', ');
  input.addEventListener('input', () => {
    set(input.value.split(multiline ? /\n/ : /[,\s]+/).map((x) => x.trim()).filter(Boolean));
    actions.renderPreview();
  });
  return h('div', { class: 'tc-field' }, h('label', null, label), input, h('span', { class: 'hint' }, hint));
}

function renderFilterBuilder(s: RunOptionsViewState, refs: RunOptionsRefs, actions: RunOptionsActions): HTMLElement {
  const f = s.opts.filter;
  const pkgs = s.st.packages;
  const list = h('div', { class: 'ro-pkg-list', role: 'listbox', 'aria-multiselectable': 'true' });
  const countEl = h('span', { class: 'tc-muted' }, `${f.packages.length} selected`);

  const renderList = () => {
    const q = s.ui.pkgSearch.toLowerCase();
    const shown = pkgs.filter((p) => !q || p.name.toLowerCase().includes(q) || p.relativePath.toLowerCase().includes(q));
    list.replaceChildren(...(shown.length ? shown.map((p) => filterPackageRow(p, s, countEl, actions)) : [h('div', { class: 'tc-muted ro-pad' }, 'No packages match.')]));
  };

  const search = h('input', { type: 'text', placeholder: 'Search packages…', value: s.ui.pkgSearch, spellcheck: 'false' }) as HTMLInputElement;
  search.addEventListener('input', () => {
    s.ui.pkgSearch = search.value;
    renderList();
  });
  const selectAll = h('a', { onclick: () => { f.packages = pkgs.filter((p) => !p.isRoot).map((p) => p.name); actions.renderPackages(); actions.renderPreview(); } }, 'All');
  const selectNone = h('a', { onclick: () => { f.packages = []; actions.renderPackages(); actions.renderPreview(); } }, 'None');
  renderList();

  const mod = (label: string, hint: string, key: 'includeDependencies' | 'includeDependents' | 'excludeSelf', disabled = false) => {
    const cb = h('input', { type: 'checkbox', checked: f[key], disabled }) as HTMLInputElement;
    cb.addEventListener('change', () => {
      f[key] = cb.checked;
      if (key !== 'excludeSelf') actions.renderPackages();
      actions.renderPreview();
    });
    return h('label', { class: `ro-check${disabled ? ' disabled' : ''}`, title: hint }, cb, h('span', null, label), h('code', { class: 'ro-syntax' }, hint));
  };

  const git = h('input', { type: 'text', value: f.gitRange, placeholder: 'main...HEAD', spellcheck: 'false' }) as HTMLInputElement;
  git.addEventListener('input', () => {
    f.gitRange = git.value;
    actions.renderPreview();
  });

  refs.filterSummary = h('div', { class: 'ro-filter-summary' });
  return h(
    'div',
    { class: 'ro-filter' },
    h('div', { class: 'ro-row-between' }, h('label', { class: 'ro-label' }, 'Packages'), h('span', { class: 'tc-row' }, countEl, h('span', { class: 'tc-muted' }, '·'), selectAll, selectNone)),
    search,
    list,
    h(
      'div',
      { class: 'ro-mods' },
      mod('Include dependencies', 'pkg...', 'includeDependencies'),
      mod('Include dependents', '...pkg', 'includeDependents'),
      mod('Exclude the selected packages themselves', '^', 'excludeSelf', !(f.includeDependencies || f.includeDependents)),
    ),
    h(
      'div',
      { class: 'ro-grid2' },
      filterListInput('Directories', f.directories, './apps/*, ./packages/**', 'Packages inside these directories (globs).', (v) => { f.directories = v; }, actions),
      h('div', { class: 'tc-field' }, h('label', null, 'Changed in git range'), git, h('span', { class: 'hint' }, 'Packages changed in a commit range, e.g. ', h('code', null, 'main...HEAD'), ' or ', h('code', null, 'HEAD^1'), '.')),
      filterListInput('Exclude packages', f.excludePackages, 'docs, @repo/config', 'Excluded with ! selectors.', (v) => { f.excludePackages = v; }, actions),
      filterListInput('Custom filters', f.customFilters, '...[origin/main]\n@repo/*', 'Raw --filter expressions, one per line.', (v) => { f.customFilters = v; }, actions, true),
    ),
    h('datalist', { id: 'ro-pkg-names' }, ...pkgs.filter((p) => !p.isRoot).map((p) => h('option', { value: p.name }))),
    refs.filterSummary,
  );
}

export function renderFilterSummary(el: HTMLElement | undefined, s: RunOptionsViewState): void {
  if (!el?.isConnected) return;
  const exprs = filterExpressions(s.opts.filter);
  el.replaceChildren(
    h('span', { class: 'tc-muted' }, 'Resulting filters:'),
    ...(exprs.length ? exprs.map((e) => h('code', { class: 'ro-token' }, `--filter=${e}`)) : [h('span', { class: 'tc-muted' }, 'none (all packages)')]),
  );
}

export function renderPackagesCard(s: RunOptionsViewState, refs: RunOptionsRefs, actions: RunOptionsActions): void {
  const el = refs.packagesCard;
  if (!el) return;
  const scopeSeg = segmented<RunScope>(
    [
      { value: 'all', label: 'All packages', icon: 'globe' },
      { value: 'filter', label: 'Filter', icon: 'filter' },
      { value: 'affected', label: 'Affected', icon: 'git-compare' },
    ],
    s.opts.scope,
    (v) => {
      s.opts.scope = v;
      actions.renderPackages();
      actions.renderPreview();
    },
  );

  const body: HTMLElement[] = [h('div', { class: 'tc-field' }, scopeSeg)];
  if (s.opts.scope === 'all') {
    body.push(h('div', { class: 'tc-muted' }, icon('info'), ' Runs the task(s) in every package that defines them (no ', h('code', null, '--filter'), ').'));
  } else if (s.opts.scope === 'affected') {
    const base = h('input', { type: 'text', value: s.opts.affectedBase, placeholder: s.st.affectedBaseSetting || 'main', spellcheck: 'false' }) as HTMLInputElement;
    base.addEventListener('input', () => {
      s.opts.affectedBase = base.value.trim();
      actions.renderPreview();
    });
    body.push(
      h(
        'div',
        { class: 'tc-field' },
        h('label', null, 'Base ref (TURBO_SCM_BASE)'),
        base,
        h('span', { class: 'hint' }, 'Only packages changed between this ref and HEAD (plus their dependents) run. Defaults to the ', h('code', null, 'turboPilot.affectedBase'), ' setting, or ', h('code', null, 'main'), '.'),
      ),
    );
  } else {
    body.push(renderFilterBuilder(s, refs, actions));
  }
  el.replaceChildren(card('Packages', 'package', body));
}

import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildRunArgs,
  compactFlags,
  defaultRunOptions,
  directorySelector,
  displayCommand,
  emptyFilter,
  filterArgs,
  filterExpressions,
  flagsToArgs,
  gitRangeSelector,
  optionsKey,
  packageSelector,
  packageTaskInvocation,
  RUN_FLAGS,
  runEnv,
  runLabel,
  splitArgs,
  taskDefinitionArgs,
  turboDisplayPrefix,
} from '../../src/features/taskRunner/runArgs';
import { findScriptKey, findScriptKeys, findTurboTaskKey, findTurboTaskKeys, offsetToPosition } from '../../src/features/taskRunner/jsonLocator';
import { buildFolderTree, countPackages, findFolder } from '../../src/features/taskRunner/folderTree';
import { formatDuration, formatRelativeTime } from '../../src/features/taskRunner/format';
import {
  formatPackageTooltipMarkdown,
  formatRunCommandLine,
  formatRunDescription,
  formatTaskTooltipParts,
  packageScriptLensCommands,
  turboTaskLensCommands,
} from '../../src/features/taskRunner/viewPresentation';
import {
  folderRunSpec,
  packageGroupForFolder,
  prefillForPackageTask,
  prefillFromTaskString,
  recordIdFromArg,
  sortPackagesForTask,
  targetRunSpec,
  taskNameFromString,
  watchPackageTaskArgs,
} from '../../src/features/taskRunner/commandLogic';
import { flagModified, packageHasAnyTask, previewArgs, snapshotOptions } from '../../src/webviews/runOptions/state';

const fixture = path.resolve(__dirname, '../../fixtures/sample-monorepo');

describe('filters', () => {
  it('builds package selectors with dependency modifiers', () => {
    const none = { includeDependencies: false, includeDependents: false, excludeSelf: false };
    expect(packageSelector('web', none)).toEqual(['web']);
    expect(packageSelector('web', { ...none, includeDependencies: true })).toEqual(['web...']);
    expect(packageSelector('web', { ...none, includeDependents: true })).toEqual(['...web']);
    expect(packageSelector('web', { ...none, includeDependents: true, includeDependencies: true })).toEqual(['...web...']);
    expect(packageSelector('web', { ...none, includeDependencies: true, excludeSelf: true })).toEqual(['web^...']);
    expect(packageSelector('@repo/ui', { ...none, includeDependents: true, excludeSelf: true })).toEqual(['...^@repo/ui']);
    expect(packageSelector('ui', { includeDependents: true, includeDependencies: true, excludeSelf: true })).toEqual(['...^ui', 'ui^...']);
    // ^ alone is meaningless and ignored
    expect(packageSelector('web', { ...none, excludeSelf: true })).toEqual(['web']);
  });

  it('normalizes directory and git range selectors', () => {
    expect(directorySelector('apps/*')).toBe('./apps/*');
    expect(directorySelector('./packages/**')).toBe('./packages/**');
    expect(directorySelector('{./apps/*}')).toBe('{./apps/*}');
    expect(directorySelector('apps\\web')).toBe('./apps/web');
    expect(directorySelector('  ')).toBe('');
    expect(gitRangeSelector('main...HEAD')).toBe('[main...HEAD]');
    expect(gitRangeSelector('[HEAD^1]')).toBe('[HEAD^1]');
    expect(gitRangeSelector('...[origin/main]')).toBe('...[origin/main]');
    expect(gitRangeSelector('')).toBe('');
  });

  it('combines all filter parts, deduped', () => {
    const spec = {
      ...emptyFilter(),
      packages: ['web', 'docs'],
      includeDependencies: true,
      directories: ['packages/*'],
      gitRange: 'main',
      excludePackages: ['@repo/config', '!docs'],
      customFilters: ['web...', '@repo/*'],
    };
    expect(filterExpressions(spec)).toEqual(['web...', 'docs...', './packages/*', '[main]', '!@repo/config', '!docs', '@repo/*']);
    expect(filterArgs({ ...emptyFilter(), packages: ['web'] })).toEqual(['--filter=web']);
    expect(filterArgs(emptyFilter())).toEqual([]);
  });
});

describe('flags', () => {
  it('catalog has unique names and valid enum choices', () => {
    const names = RUN_FLAGS.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    for (const f of RUN_FLAGS) if (f.type === 'enum') expect(f.choices?.length).toBeGreaterThan(0);
    for (const n of ['force', 'cache', 'no-cache', 'remote-only', 'continue', 'concurrency', 'only', 'output-logs', 'log-order', 'graph', 'summarize', 'env-mode', 'log-prefix', 'json', 'log-file']) {
      expect(names).toContain(n);
    }
  });

  it('converts typed values to CLI args in catalog order', () => {
    expect(
      flagsToArgs({ concurrency: '50%', force: true, 'output-logs': 'errors-only', graph: true, 'cache-workers': 4, only: false, 'log-file': '', profile: 'p.json', bogus: true }),
    ).toEqual(['--force', '--concurrency=50%', '--output-logs=errors-only', '--cache-workers=4', '--graph', '--profile=p.json']);
  });

  it('drops dry-run incompatible and watch-unsupported flags', () => {
    expect(flagsToArgs({ force: true, graph: 'g.html', summarize: true, ui: 'tui' }, { dryRun: true })).toEqual(['--force']);
    expect(flagsToArgs({ force: true, concurrency: 2, only: true }, { watch: true })).toEqual(['--concurrency=2', '--only']);
  });

  it('compacts unset values', () => {
    expect(compactFlags({ force: false, only: true, cache: '', graph: '', 'log-file': true, x: true } as any)).toEqual({ only: true, 'log-file': true });
  });
});

describe('buildRunArgs', () => {
  it('builds run args for all scopes', () => {
    const base = defaultRunOptions({ tasks: ['build', 'lint'], flags: { force: true } });
    expect(buildRunArgs(base)).toEqual(['run', 'build', 'lint', '--force']);
    expect(buildRunArgs({ ...base, scope: 'affected' })).toEqual(['run', 'build', 'lint', '--affected', '--force']);
    expect(buildRunArgs({ ...base, scope: 'filter', filter: { ...emptyFilter(), packages: ['web'], includeDependents: true } })).toEqual([
      'run',
      'build',
      'lint',
      '--filter=...web',
      '--force',
    ]);
    // filters are ignored unless scope is "filter"
    expect(buildRunArgs({ ...base, filter: { ...emptyFilter(), packages: ['web'] } })).toEqual(['run', 'build', 'lint', '--force']);
  });

  it('appends pass-through args after -- and builds dry runs', () => {
    const o = defaultRunOptions({ tasks: ['test'], passThrough: `--reporter "dot x" -u`, flags: { graph: true } });
    expect(buildRunArgs(o)).toEqual(['run', 'test', '--graph', '--', '--reporter', 'dot x', '-u']);
    expect(buildRunArgs(o, { dryRun: true })).toEqual(['run', 'test', '--dry=json']);
    expect(buildRunArgs({ ...o, watch: true, passThrough: '' })).toEqual(['watch', 'test']);
    expect(buildRunArgs({ ...o, watch: true }, { dryRun: true })[0]).toBe('run');
  });

  it('env, labels and storage keys', () => {
    expect(runEnv({ scope: 'affected', affectedBase: '' }, 'develop')).toEqual({ TURBO_SCM_BASE: 'develop' });
    expect(runEnv({ scope: 'affected', affectedBase: 'origin/main' }, 'develop')).toEqual({ TURBO_SCM_BASE: 'origin/main' });
    expect(runEnv({ scope: 'affected', affectedBase: '' })).toBeUndefined();
    expect(runEnv({ scope: 'all', affectedBase: 'x' })).toBeUndefined();
    expect(runLabel(defaultRunOptions({ tasks: ['build'] }))).toBe('build');
    expect(runLabel(defaultRunOptions({ tasks: ['build'], scope: 'affected' }))).toBe('build (affected)');
    expect(runLabel(defaultRunOptions({ tasks: ['dev'], watch: true, scope: 'filter', filter: { ...emptyFilter(), packages: ['web', 'docs'] } }))).toBe(
      'watch dev --filter=web,docs',
    );
    expect(optionsKey(['lint', 'build', ' build '])).toBe('build lint');
  });
});

describe('splitArgs', () => {
  it('handles quotes and whitespace', () => {
    expect(splitArgs('')).toEqual([]);
    expect(splitArgs('  a  b ')).toEqual(['a', 'b']);
    expect(splitArgs(`--name="hello world" 'it''s' ""`)).toEqual(['--name=hello world', 'its', '']);
    expect(splitArgs(`"a \\"q\\" b"`)).toEqual(['a "q" b']);
  });
});

describe('package task invocation', () => {
  const web = { name: 'web', isRoot: false, absPath: '/repo/apps/web' };
  const root = { name: '//', isRoot: true, absPath: '/repo' };
  it('uses turbo for tasks defined in turbo.json', () => {
    expect(packageTaskInvocation(web, { taskName: 'build', inTurboJson: true }, 'npm')).toEqual({ kind: 'turbo', args: ['run', 'build', '--filter=web'] });
    expect(packageTaskInvocation(web, { taskName: 'build', inTurboJson: true }, 'npm', { dependents: true })).toEqual({
      kind: 'turbo',
      args: ['run', 'build', '--filter=...web'],
    });
    expect(packageTaskInvocation(root, { taskName: 'lint', inTurboJson: true }, 'pnpm')).toEqual({ kind: 'turbo', args: ['run', '//#lint'] });
  });

  it('falls back to the package manager for script-only tasks', () => {
    expect(packageTaskInvocation(web, { taskName: 'storybook', inTurboJson: false }, 'pnpm')).toEqual({
      kind: 'script',
      command: 'pnpm',
      args: ['run', 'storybook'],
      cwd: '/repo/apps/web',
    });
    expect(packageTaskInvocation(root, { taskName: 'build', inTurboJson: false }, 'npm')).toMatchObject({ kind: 'script', command: 'npm', cwd: '/repo' });
  });

  it('task definition args (tasks.json)', () => {
    expect(taskDefinitionArgs({ task: 'build lint' })).toEqual(['run', 'build', 'lint']);
    expect(taskDefinitionArgs({ task: 'build', filter: ['web', '...ui'], args: ['--force'] })).toEqual(['run', 'build', '--filter=web', '--filter=...ui', '--force']);
    expect(taskDefinitionArgs({ task: 'dev', filter: 'web' })).toEqual(['run', 'dev', '--filter=web']);
  });

  it('display helpers', () => {
    expect(turboDisplayPrefix('npm', true)).toEqual(['npx', 'turbo']);
    expect(turboDisplayPrefix('pnpm', true)).toEqual(['pnpm', 'exec', 'turbo']);
    expect(turboDisplayPrefix('yarn', false)).toEqual(['turbo']);
    expect(displayCommand(['turbo', 'run', 'build', '--filter=...web', '--filter=!docs', '--', 'a b'])).toBe('turbo run build --filter=...web "--filter=!docs" -- "a b"');
  });
});

describe('jsonLocator', () => {
  it('finds scripts in a fixture package.json', () => {
    const text = fs.readFileSync(path.join(fixture, 'apps/web/package.json'), 'utf8');
    expect(findScriptKeys(text).map((k) => k.name)).toEqual(['build', 'dev', 'lint', 'test']);
    const lint = findScriptKey(text, 'lint')!;
    expect(text.slice(lint.offset, lint.offset + lint.length)).toBe('"lint"');
    expect(findScriptKey(text, 'missing')).toBeUndefined();
  });

  it('finds turbo.json task keys (tasks or pipeline, with comments)', () => {
    const text = fs.readFileSync(path.join(fixture, 'turbo.json'), 'utf8');
    expect(findTurboTaskKeys(text).map((k) => k.name)).toEqual(['build', 'lint', 'test', 'dev', 'typecheck']);
    const legacy = `{\n  // comment\n  "pipeline": {\n    "web#build": {},\n  }\n}`;
    const key = findTurboTaskKey(legacy, 'web#build')!;
    expect(offsetToPosition(legacy, key.offset)).toEqual({ line: 3, character: 4 });
    expect(findTurboTaskKeys('not json')).toEqual([]);
  });
});

describe('folderTree', () => {
  it('groups packages by parent directories', () => {
    const tree = buildFolderTree([
      { name: 'web', relativePath: 'apps/web' },
      { name: 'docs', relativePath: 'apps/docs' },
      { name: '@repo/ui', relativePath: 'packages/ui' },
      { name: 'tool', relativePath: 'packages/tools/tool' },
      { name: 'top', relativePath: 'top' },
    ]);
    expect(tree.folders.map((f) => f.name)).toEqual(['apps', 'packages']);
    expect(tree.packages.map((p) => p.name)).toEqual(['top']);
    expect(tree.folders[0].packages.map((p) => p.name)).toEqual(['docs', 'web']);
    expect(findFolder(tree, 'packages/tools')?.packages.map((p) => p.name)).toEqual(['tool']);
    expect(countPackages(tree)).toBe(5);
  });
});

describe('format', () => {
  it('formats durations and relative times', () => {
    expect(formatDuration(850)).toBe('850ms');
    expect(formatDuration(1234)).toBe('1.2s');
    expect(formatDuration(42_000)).toBe('42s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(3_900_000)).toBe('1h 5m');
    expect(formatRelativeTime(1000, 2000)).toBe('just now');
    expect(formatRelativeTime(0, 5 * 60_000)).toBe('5m ago');
    expect(formatRelativeTime(0, 3 * 3600_000)).toBe('3h ago');
  });
});

describe('commandLogic', () => {
  const pkgs: { name: string; isRoot: boolean; relativePath: string; scripts: Record<string, string> }[] = [
    { name: '//', isRoot: true, relativePath: '', scripts: { build: 'turbo run build' } },
    { name: 'web', isRoot: false, relativePath: 'apps/web', scripts: { build: 'next build', dev: 'next dev' } },
    { name: 'docs', isRoot: false, relativePath: 'apps/docs', scripts: { build: 'next build' } },
    { name: '@repo/ui', isRoot: false, relativePath: 'packages/ui', scripts: { lint: 'eslint .' } },
  ];

  it('detects grouping folders without matching packages themselves or outside paths', () => {
    const root = path.resolve('/repo');
    expect(packageGroupForFolder(root, path.join(root, 'apps'), pkgs)).toEqual({ rel: 'apps', count: 2 });
    expect(packageGroupForFolder(root, path.join(root, 'apps', 'web'), pkgs)).toBeUndefined();
    expect(packageGroupForFolder(root, root, pkgs)).toBeUndefined();
    expect(packageGroupForFolder(root, path.resolve('/other'), pkgs)).toBeUndefined();
  });

  it('builds run/watch specs for folders and targets', () => {
    expect(folderRunSpec('run', 'build', 'apps')).toEqual({ args: ['run', 'build', '--filter=./apps/**'], label: 'build (apps/)' });
    expect(folderRunSpec('watch', 'dev', 'apps')).toEqual({ args: ['watch', 'dev', '--filter=./apps/**'], label: 'watch dev (apps/)' });
    expect(targetRunSpec('run', 'build', 'all')).toEqual({ args: ['run', 'build'], label: 'build' });
    expect(targetRunSpec('watch', 'build', 'all')).toEqual({ args: ['watch', 'build'], label: 'watch build' });
    expect(targetRunSpec('run', 'test', 'affected')).toEqual({ args: ['run', 'test', '--affected'], label: 'test (affected)' });
    expect(targetRunSpec('watch', 'dev', 'pick', ['web', 'docs'])).toEqual({
      args: ['watch', 'dev', '--filter=web', '--filter=docs'],
      label: 'watch dev (web, docs)',
    });
  });

  it('builds watch args and extracts task names', () => {
    expect(watchPackageTaskArgs({ name: '//', isRoot: true }, 'lint')).toEqual(['watch', '//#lint']);
    expect(watchPackageTaskArgs({ name: 'web', isRoot: false }, 'dev')).toEqual(['watch', 'dev', '--filter=web']);
    expect(taskNameFromString('build')).toBe('build');
    expect(taskNameFromString('@repo/ui#lint')).toBe('lint');
    expect(taskNameFromString('//#format')).toBe('format');
  });

  it('builds prefill options for package tasks and task strings', () => {
    expect(prefillForPackageTask({ name: '//', isRoot: true }, 'format')).toEqual({ tasks: ['//#format'], scope: 'all' });
    expect(prefillForPackageTask({ name: 'web', isRoot: false }, 'build')).toEqual({
      tasks: ['build'],
      scope: 'filter',
      filter: { ...emptyFilter(), packages: ['web'] },
    });
    expect(prefillFromTaskString('build')).toEqual({ tasks: ['build'], scope: 'all' });
    expect(prefillFromTaskString('//#format')).toEqual({ tasks: ['//#format'], scope: 'all' });
    expect(prefillFromTaskString('web#dev')).toEqual({
      tasks: ['dev'],
      scope: 'filter',
      filter: { ...emptyFilter(), packages: ['web'] },
    });
  });

  it('sorts non-root packages with matching scripts first and extracts record IDs', () => {
    expect(sortPackagesForTask(pkgs, 'lint').map((p) => p.name)).toEqual(['@repo/ui', 'web', 'docs']);
    expect(sortPackagesForTask(pkgs, 'dev').map((p) => p.name)).toEqual(['web', 'docs', '@repo/ui']);
    expect(recordIdFromArg({ kind: 'run', rec: { id: 'r1' } })).toBe('r1');
    expect(recordIdFromArg({ id: 'r2' })).toBe('r2');
    expect(recordIdFromArg('r3')).toBe('r3');
    expect(recordIdFromArg('')).toBeUndefined();
    expect(recordIdFromArg(null)).toBeUndefined();
  });
});

describe('runOptions webview state helpers', () => {
  it('splits preview args, deduplicates defaults, and checks package tasks & flags', () => {
    const opts = defaultRunOptions({ tasks: ['build'], flags: { ui: 'tui', force: true, only: false }, passThrough: '--watch' });
    expect(previewArgs(opts, ['--ui=stream', '--color'])).toEqual({
      main: ['run', 'build', '--force', '--ui=tui'],
      defaults: ['--color'],
      pass: ['--', '--watch'],
    });
    expect(snapshotOptions(opts).flags).toEqual({ ui: 'tui', force: true });

    const forceSpec = RUN_FLAGS.find((f) => f.name === 'force');
    const onlySpec = RUN_FLAGS.find((f) => f.name === 'only');
    expect(forceSpec && flagModified(opts, forceSpec)).toBe(true);
    expect(onlySpec && flagModified(opts, onlySpec)).toBe(false);

    expect(packageHasAnyTask(['build', 'lint'], ['web#build'])).toBe(true);
    expect(packageHasAnyTask(['lint'], ['build'])).toBe(false);
  });
});

describe('taskRunner view presentation helpers', () => {
  const webPkg = {
    name: 'web',
    version: '1.0.0',
    relativePath: 'apps/web',
    absPath: '/repo/apps/web',
    packageJsonPath: '/repo/apps/web/package.json',
    turboJsonPath: '/repo/apps/web/turbo.json',
    scripts: { build: 'next build', dev: 'next dev' },
    dependencies: ['@repo/ui'],
    allDependencies: { '@repo/ui': '*' },
    dependents: [],
    isRoot: false,
  };

  it('formats package and task tooltip markdown', () => {
    const buildTask = {
      taskId: 'web#build',
      taskName: 'build',
      packageName: 'web',
      command: 'next build',
      inTurboJson: true,
      definitionKey: 'build',
      definition: { dependsOn: ['^build'], outputs: ['.next/**'], cache: true, env: ['API_URL'] },
    };
    const pkgMd = formatPackageTooltipMarkdown(webPkg, [buildTask]);
    expect(pkgMd).toContain('**web** `1.0.0`');
    expect(pkgMd).toContain('package turbo.json');
    expect(pkgMd).toContain('1 task (1 in turbo.json)');
    expect(pkgMd).toContain('**Depends on:** `@repo/ui`');

    const parts = formatTaskTooltipParts(webPkg, buildTask, 'pnpm');
    expect(parts.header).toContain('web#build');
    expect(parts.command).toBe('next build');
    expect(parts.body).toContain('| **turbo.json key** | `build` |');
    expect(parts.body).toContain('| **env** | `API\\_URL` |');
    expect(parts.body).toContain('turbo run build --filter=web');

    const plainParts = formatTaskTooltipParts(webPkg, { taskId: 'web#format', taskName: 'format', packageName: 'web', inTurboJson: false }, 'pnpm');
    expect(plainParts.body).toContain('Not defined in turbo.json');
    expect(plainParts.body).toContain('No `format` script in package.json');
  });

  it('formats run descriptions and command lines', () => {
    const now = 100_000;
    expect(formatRunDescription({ id: '1', label: 'build', cwd: '/repo', status: 'running', startedAt: now - 2500 }, now)).toBe('running · 2.5s');
    expect(formatRunDescription({ id: '2', label: 'build', cwd: '/repo', status: 'succeeded', startedAt: now - 5000, endedAt: now - 2000 }, now)).toBe('3.0s · just now');
    expect(formatRunDescription({ id: '3', label: 'test', cwd: '/repo', status: 'failed', exitCode: 1, startedAt: now - 65_000, endedAt: now - 60_000 }, now)).toContain('failed (exit 1) · 5.0s');
    expect(formatRunDescription({ id: '4', label: 'dev', cwd: '/repo', status: 'stopped', startedAt: now - 5000, endedAt: now - 1000 }, now)).toContain('stopped ·');

    expect(formatRunCommandLine({ id: '1', label: 'build', cwd: '/repo', status: 'running', startedAt: now, turboArgs: ['run', 'build'] })).toBe('turbo run build');
    expect(formatRunCommandLine({ id: '2', label: 'fmt', cwd: '/repo', status: 'running', startedAt: now, command: { command: 'npm', args: ['run', 'fmt'] } })).toBe('npm run fmt');
    expect(formatRunCommandLine({ id: '3', label: 'custom', cwd: '/repo', status: 'running', startedAt: now })).toBe('custom');
  });

  it('builds CodeLens command specs for package.json and turbo.json', () => {
    const ws = { packageManager: 'npm' as const, packages: [webPkg] };
    expect(packageScriptLensCommands(ws, webPkg, 'build', { inTurboJson: true }).map((c) => c.command)).toEqual([
      'turboPilot.runPackageTask',
      'turboPilot.runPackageTaskWithOptions',
      'turboPilot.showTaskGraphForTask',
    ]);
    expect(packageScriptLensCommands(ws, { name: '//', isRoot: true, relativePath: '' }, 'format', { inTurboJson: true }).map((c) => c.command)).toEqual([
      'turboPilot.runPackageTask',
      'turboPilot.runPackageTaskWithOptions',
    ]);
    expect(packageScriptLensCommands(ws, webPkg, 'plain', { inTurboJson: false }).map((c) => c.title)).toEqual(['$(play) Run script']);

    expect(turboTaskLensCommands(ws, 'build')[0].title).toBe('$(run-all) Run in all packages (1)');
    expect(turboTaskLensCommands(ws, 'web#build').map((c) => c.command)).toEqual([
      'turboPilot.runPackageTask',
      'turboPilot.runTaskWithOptions',
      'turboPilot.showTaskGraphForTask',
    ]);
    expect(turboTaskLensCommands(ws, '//#format').map((c) => c.command)).toEqual([
      'turboPilot.runPackageTask',
      'turboPilot.runTaskWithOptions',
    ]);
  });
});

import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getPackageTasks, loadWorkspace } from '../../src/core/workspaceLoader';
import type { DryRunJson } from '../../src/core/turboCli';
import {
  allPaths,
  computeVisibility,
  focusSet,
  makeGraph,
  reachable,
  shortestPath,
  tracePaths,
} from '../../src/features/graph/algorithms';
import { buildPackageElements, buildTaskElements, structureKey } from '../../src/features/graph/elements';
import {
  affectedNames,
  affectedReason,
  createGraphState,
  exportPngFilename,
  kindColor,
  pruneUiForWorkspace,
} from '../../src/webviews/graph/state';
import type { GraphTheme } from '../../src/webviews/graph/theme';
import {
  affectedQuery,
  buildPackageGraphModel,
  buildTaskGraphModel,
  describeAffectedReason,
  joinRoot,
  packageFolder,
  packageKind,
  parseAffected,
} from '../../src/features/graph/model';

const fixture = path.resolve(__dirname, '../../fixtures/sample-monorepo');

// a -> b -> d, a -> c -> d, d -> e, x isolated
const nodes = [
  { name: 'a', dependencies: ['b', 'c'] },
  { name: 'b', dependencies: ['d'] },
  { name: 'c', dependencies: ['d'] },
  { name: 'd', dependencies: ['e'] },
  { name: 'e', dependencies: [] },
  { name: 'x', dependencies: ['missing'] },
  { name: '//', dependencies: [] },
];

describe('graph algorithms', () => {
  const g = makeGraph(nodes);

  it('builds adjacency both ways and ignores unknown deps', () => {
    expect(g.deps.get('a')).toEqual(['b', 'c']);
    expect(g.dependents.get('d')).toEqual(['b', 'c']);
    expect(g.deps.get('x')).toEqual([]);
  });

  it('walks transitive deps with depth', () => {
    expect([...reachable('a', g.deps).keys()].sort()).toEqual(['b', 'c', 'd', 'e']);
    expect([...reachable('a', g.deps, 1).keys()].sort()).toEqual(['b', 'c']);
    expect(reachable('a', g.deps, 2).get('d')).toBe(2);
  });

  it('computes focus sets', () => {
    expect([...focusSet(g, 'd', { depth: 0, includeDependencies: true, includeDependents: true })].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect([...focusSet(g, 'd', { depth: 1, includeDependencies: false, includeDependents: true })].sort()).toEqual(['b', 'c', 'd']);
    expect([...focusSet(g, 'd', { depth: 0, includeDependencies: true, includeDependents: false })].sort()).toEqual(['d', 'e']);
  });

  it('finds shortest and all paths', () => {
    expect(shortestPath(g.deps, 'a', 'e')).toEqual(['a', 'b', 'd', 'e']);
    expect(shortestPath(g.deps, 'e', 'a')).toBeUndefined();
    expect(allPaths(g.deps, 'a', 'e')).toEqual([
      ['a', 'b', 'd', 'e'],
      ['a', 'c', 'd', 'e'],
    ]);
    expect(allPaths(g.deps, 'x', 'e')).toEqual([]);
  });

  it('traces in reverse direction when needed', () => {
    const t = tracePaths(g, 'e', 'b', false);
    expect(t.reversed).toBe(true);
    expect(t.paths).toEqual([['b', 'd', 'e']]);
  });

  it('computes visibility with hidden, root, focus and trace', () => {
    expect([...computeVisibility(nodes, { hidden: ['x'], showRoot: false }).nodes].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(computeVisibility(nodes, { hidden: [], showRoot: true }).nodes.has('//')).toBe(true);
    const focus = computeVisibility(nodes, { hidden: ['a', 'b'], showRoot: false, focus: { name: 'c', depth: 0, includeDependencies: true, includeDependents: true } });
    expect([...focus.nodes].sort()).toEqual(['a', 'c', 'd', 'e']);
    const trace = computeVisibility(nodes, { hidden: [], showRoot: false, trace: { from: 'a', to: 'e', all: true } });
    expect([...trace.nodes].sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(trace.pathEdges.has('a->b')).toBe(true);
    expect(trace.pathEdges.has('d->e')).toBe(true);
    const none = computeVisibility(nodes, { hidden: [], showRoot: false, trace: { from: 'x', to: 'e', all: false } });
    expect(none.trace?.paths).toEqual([]);
    expect([...none.nodes].sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'x']);
  });
});

describe('graph model', () => {
  it('classifies packages', () => {
    expect(packageFolder('apps/web')).toBe('apps');
    expect(packageFolder('packages/tools/x')).toBe('packages/tools');
    expect(packageFolder('')).toBe('');
    expect(packageKind('apps/web', false)).toBe('app');
    expect(packageKind('packages/ui', false)).toBe('package');
    expect(packageKind('', true)).toBe('root');
  });

  it('builds the package graph model from the fixture', async () => {
    const ws = await loadWorkspace(fixture);
    const model = buildPackageGraphModel(ws, (n) => getPackageTasks(ws, ws.packages.find((p) => p.name === n)!));
    const web = model.packages.find((p) => p.name === 'web')!;
    expect(web.kind).toBe('app');
    expect(web.folder).toBe('apps');
    expect(web.dependencies).toEqual(['@repo/ui']);
    expect(web.tasks.map((t) => t.name)).toEqual(['build', 'dev', 'lint', 'test']);
    expect(model.turboTaskNames).toEqual(['build', 'dev', 'lint', 'test', 'typecheck']);
    expect(model.packages.find((p) => p.name === '//')!.kind).toBe('root');

    const vis = computeVisibility(model.packages, { hidden: [], showRoot: false });
    const els = buildPackageElements(model, vis, { groupByFolder: true, affected: new Set(['web']), measure: (s) => s.length * 7 });
    const ids = els.map((e) => e.data.id);
    expect(ids).toContain('folder:apps');
    expect(ids).toContain('folder:packages');
    expect(ids).not.toContain('//');
    expect(els.find((e) => e.data.id === 'web')!.classes).toContain('affected');
    expect(els.find((e) => e.data.id === 'web')!.data.parent).toBe('folder:apps');
    expect(ids).toContain('web->@repo/ui');
    expect(structureKey(els, 'x')).toBe(structureKey(buildPackageElements(model, vis, { groupByFolder: true, measure: () => 1 }), 'x'));
  });

  it('joins turbo relative paths onto the root', () => {
    expect(joinRoot('C:\\repo', 'apps\\web\\.turbo\\turbo-build.log')).toBe('C:\\repo\\apps\\web\\.turbo\\turbo-build.log');
    expect(joinRoot('/repo', 'apps/web')).toBe('/repo/apps/web');
    expect(joinRoot('/repo', '')).toBeUndefined();
  });

  it('converts a dry run into a task graph', () => {
    const base = {
      hash: 'h',
      inputs: { 'package.json': 'abc' },
      hashOfExternalDependencies: '',
      cliArguments: [],
      excludedOutputs: null,
      expandedOutputs: [],
      framework: '',
      envMode: 'strict',
      environmentVariables: { specified: { env: ['API'], passThroughEnv: null }, configured: [], inferred: [], passthrough: null },
    };
    const dry = {
      turboVersion: '2.11.8',
      packages: ['a', 'b'],
      tasks: [
        {
          ...base,
          taskId: 'a#build',
          task: 'build',
          package: 'a',
          command: 'tsc',
          cache: { local: true, remote: false, status: 'HIT', timeSaved: 1200 },
          outputs: ['dist/**'],
          logFile: 'packages/a/.turbo/turbo-build.log',
          directory: 'packages/a',
          dependencies: ['b#build', 'ghost#build'],
          dependents: [],
          resolvedTaskDefinition: { dependsOn: ['^build'], cache: true },
        },
        {
          ...base,
          taskId: 'b#build',
          task: 'build',
          package: 'b',
          command: '<NONEXISTENT>',
          cache: { local: false, remote: false, status: 'MISS', timeSaved: 0 },
          outputs: null,
          logFile: '',
          directory: 'packages/b',
          dependencies: [],
          dependents: ['a#build'],
          resolvedTaskDefinition: { persistent: true, cache: false },
        },
      ],
    } as unknown as DryRunJson;
    const m = buildTaskGraphModel(dry, '/repo');
    const a = m.tasks[0];
    expect(a.dependencies).toEqual(['b#build']);
    expect(a.cacheStatus).toBe('HIT');
    expect(a.dependsOn).toEqual(['^build']);
    expect(a.env.specified).toEqual(['API']);
    expect(a.logFile).toBe('/repo/packages/a/.turbo/turbo-build.log');
    const b = m.tasks[1];
    expect(b.command).toBeUndefined();
    expect(b.persistent).toBe(true);
    expect(b.cacheDisabled).toBe(true);
    expect(b.logFile).toBeUndefined();

    const els = buildTaskElements(m, { groupByPackage: false, measure: (s) => s.length * 7 });
    expect(els.find((e) => e.data.id === 'a#build')!.classes).toBe('task hit');
    expect(els.find((e) => e.data.id === 'b#build')!.classes).toBe('task nocache persistent noscript');
    expect(els.filter((e) => e.group === 'edges').map((e) => e.data.id)).toEqual(['a#build->b#build']);
    const grouped = buildTaskElements(m, { groupByPackage: true, measure: () => 10 });
    expect(grouped.find((e) => e.data.id === 'a#build')!.data.parent).toBe('pkg:a');
  });

  it('builds affected queries and parses results', () => {
    expect(affectedQuery()).toBe('query { affectedPackages { items { name path reason { __typename } } } }');
    expect(affectedQuery('origin/main')).toContain('affectedPackages(base: "origin/main")');
    expect(parseAffected({ affectedPackages: { items: [{ name: 'web', path: 'apps/web', reason: { __typename: 'FileChanged' } }] } })).toEqual([
      { name: 'web', path: 'apps/web', reason: 'Files changed' },
    ]);
    expect(parseAffected(null)).toEqual([]);
    expect(describeAffectedReason('SomethingNew')).toBe('Something New');
  });
});

describe('graph webview state helpers', () => {
  const theme = { app: '#111', pkg: '#222', root: '#333' } as GraphTheme;

  it('prunes stale package, focus, trace, and task references on workspace reload', async () => {
    const ws = await loadWorkspace(fixture);
    const model = buildPackageGraphModel(ws, (n) => {
      const pkg = ws.packages.find((p) => p.name === n);
      return pkg ? getPackageTasks(ws, pkg) : [];
    });
    const state = createGraphState(theme, {
      hidden: ['web', 'removed-pkg'],
      focus: { name: 'removed-pkg', depth: 1, includeDependencies: true, includeDependents: true },
      trace: { from: 'web', to: 'removed-pkg', all: false },
      taskSelection: ['build', 'removed-task'],
      taskPackages: ['web', 'removed-pkg'],
    });
    pruneUiForWorkspace(state.ui, model);
    expect(state.ui.hidden).toEqual(['web']);
    expect(state.ui.focus).toBeUndefined();
    expect(state.ui.trace).toBeUndefined();
    expect(state.ui.taskSelection).toEqual(['build']);
    expect(state.ui.taskPackages).toEqual(['web']);
  });

  it('computes export filenames, affected helpers, and package kind colors', () => {
    expect(exportPngFilename({ mode: 'packages', taskSelection: ['build'] })).toBe('package-graph.png');
    expect(exportPngFilename({ mode: 'tasks', taskSelection: ['build', 'test:unit'] })).toBe('task-graph-build-test_unit.png');
    expect(exportPngFilename({ mode: 'tasks', taskSelection: [] })).toBe('task-graph-tasks.png');

    const state = createGraphState(theme);
    expect([...affectedNames(state)]).toEqual([]);
    expect(affectedReason(state, 'web')).toBe('');
    state.affected = { status: 'ok', value: [{ name: 'web', path: 'apps/web', reason: 'Files changed' }] };
    expect([...affectedNames(state)]).toEqual(['web']);
    expect(affectedReason(state, 'web')).toBe('Files changed');
    expect(kindColor(theme, { kind: 'app' })).toBe('#111');
    expect(kindColor(theme, { kind: 'package' })).toBe('#222');
    expect(kindColor(theme, { kind: 'root' })).toBe('#333');
  });
});

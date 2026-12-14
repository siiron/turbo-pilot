import path from 'node:path';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadWorkspace } from '../../src/core/workspaceLoader';
import {
  buildPackageDetails,
  lineOfKey,
  mergeDefinitions,
  parseDependsOn,
  summarizePackageTurboJson,
} from '../../src/features/details/model';
import {
  countExternalDepTypes,
  filterExternalDeps,
  formatCacheStatus,
  getTaskBadges,
} from '../../src/webviews/details/state';

const fixture = path.resolve(__dirname, '../../fixtures/sample-monorepo');
const readPkg = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

describe('package details model', () => {
  it('parses dependsOn references', () => {
    expect(parseDependsOn('^build', 'web')).toMatchObject({ kind: 'topological', task: 'build' });
    expect(parseDependsOn('build', 'web')).toMatchObject({ kind: 'same', task: 'build', package: 'web' });
    expect(parseDependsOn('@repo/ui#build', 'web')).toMatchObject({ kind: 'package', task: 'build', package: '@repo/ui' });
    expect(parseDependsOn('//#format', 'web')).toMatchObject({ kind: 'package', task: 'format', package: '//' });
    expect(parseDependsOn('$TURBO_EXTENDS$', 'web')).toBeUndefined();
  });

  it('finds the line of a key', () => {
    const text = '{\n  "tasks": {\n    "build": {},\n    "web#build": { "outputs": [] }\n  }\n}';
    expect(lineOfKey(text, ['tasks', 'build'])).toBe(2);
    expect(lineOfKey(text, ['tasks', 'web#build'])).toBe(3);
    expect(lineOfKey(text, ['tasks', 'nope'])).toBeUndefined();
  });

  it('merges package-level definitions with $TURBO_EXTENDS$', () => {
    const merged = mergeDefinitions({ dependsOn: ['^build'], outputs: ['dist/**'], cache: true }, { outputs: ['$TURBO_EXTENDS$', '.next/**'], cache: false });
    expect(merged).toEqual({ dependsOn: ['^build'], outputs: ['dist/**', '.next/**'], cache: false });
    expect(mergeDefinitions({ outputs: ['dist/**'] }, { outputs: ['out/**'] })!.outputs).toEqual(['out/**']);
    expect(mergeDefinitions(undefined, undefined)).toBeUndefined();
  });

  it('summarizes a package turbo.json', () => {
    const s = summarizePackageTurboJson({ path: 'x/turbo.json', text: '{\n  // c\n  "extends": ["//"],\n  "tasks": {\n    "build": { "outputs": [".next/**"] }\n  }\n}' });
    expect(s.extends).toEqual(['//']);
    expect(s.tasks).toEqual([{ key: 'build', line: 4, definition: { outputs: ['.next/**'] } }]);
    expect(s.error).toBeUndefined();
  });

  it('builds details for a fixture package', async () => {
    const ws = await loadWorkspace(fixture);
    const web = ws.packages.find((p) => p.name === 'web')!;
    const m = buildPackageDetails(ws, web, readPkg(web.packageJsonPath));
    expect(m.kind).toBe('app');
    expect(m.tasks.map((t) => t.name)).toEqual(['build', 'dev', 'lint', 'test']);
    const build = m.tasks.find((t) => t.name === 'build')!;
    expect(build.dependsOn).toEqual([expect.objectContaining({ kind: 'topological', task: 'build' })]);
    expect(build.sources).toEqual([expect.objectContaining({ scope: 'root', key: 'build', line: 4 })]);
    const dev = m.tasks.find((t) => t.name === 'dev')!;
    expect(dev.persistent).toBe(true);
    expect(dev.cache).toBe(false);
    const test = m.tasks.find((t) => t.name === 'test')!;
    expect(test.dependsOn[0]).toMatchObject({ kind: 'same', task: 'build' });
    expect(m.internalDependencies).toEqual([expect.objectContaining({ name: '@repo/ui', range: '*', type: 'dependencies', internal: true })]);
    expect(m.externalDependencies).toEqual([]);

    const ui = ws.packages.find((p) => p.name === '@repo/ui')!;
    const um = buildPackageDetails(ws, ui, readPkg(ui.packageJsonPath));
    expect(um.dependents.map((d) => d.name)).toEqual(['docs', 'web']);
    expect(um.dependents[0].range).toBe('*');
    expect(um.kind).toBe('package');
  });

  it('applies a package-level turbo.json', async () => {
    const ws = await loadWorkspace(fixture);
    const web = ws.packages.find((p) => p.name === 'web')!;
    const m = buildPackageDetails(
      ws,
      web,
      { ...readPkg(web.packageJsonPath), devDependencies: { typescript: '^5.0.0' } },
      { path: path.join(web.absPath, 'turbo.json'), text: '{ "extends": ["//"], "tasks": { "build": { "outputs": ["$TURBO_EXTENDS$", ".next/**"] }, "e2e": { "cache": false } } }' },
    );
    const build = m.tasks.find((t) => t.name === 'build')!;
    expect(build.definition?.outputs).toEqual(['dist/**', '.next/**']);
    expect(build.sources.map((s) => s.scope)).toEqual(['root', 'package']);
    const e2e = m.tasks.find((t) => t.name === 'e2e')!;
    expect(e2e.inTurboJson).toBe(true);
    expect(e2e.command).toBeUndefined();
    expect(m.externalDependencies).toEqual([expect.objectContaining({ name: 'typescript', type: 'devDependencies', internal: false })]);
    expect(m.packageTurboJson?.tasks.map((t) => t.key)).toEqual(['build', 'e2e']);
  });

  it('marks scripts that turbo.json does not know', async () => {
    const ws = await loadWorkspace(fixture);
    const root = ws.packages.find((p) => p.name === '//')!;
    const m = buildPackageDetails(ws, root, readPkg(root.packageJsonPath));
    expect(m.isRoot).toBe(true);
    expect(m.kind).toBe('root');
    expect(m.scriptsOnly).toEqual(['build', 'dev', 'lint']);
    expect(m.tasks.every((t) => !t.inTurboJson)).toBe(true);
  });
});

describe('details webview state helpers', () => {
  const makeGraphTask = (over: Partial<Parameters<typeof formatCacheStatus>[0]> = {}) => ({
    id: 'web#build',
    task: 'build',
    package: 'web',
    directory: 'apps/web',
    hash: 'abc',
    cacheStatus: 'MISS',
    cacheLocal: false,
    cacheRemote: false,
    timeSaved: 0,
    cacheDisabled: false,
    persistent: false,
    interactive: false,
    dependsOn: [],
    dependencies: [],
    dependents: [],
    with: [],
    inputs: {},
    outputs: [],
    expandedOutputs: [],
    env: { specified: [], configured: [], inferred: [], passThrough: [] },
    resolvedTaskDefinition: {},
    ...over,
  });

  it('formats dry-run cache status labels', () => {
    expect(formatCacheStatus(makeGraphTask())).toBe('MISS');
    expect(formatCacheStatus(makeGraphTask({ cacheDisabled: true }))).toBe('caching disabled');
    expect(formatCacheStatus(makeGraphTask({ cacheStatus: 'HIT', cacheLocal: true }))).toBe('HIT (local)');
    expect(formatCacheStatus(makeGraphTask({ cacheStatus: 'HIT', cacheLocal: true, cacheRemote: true }))).toBe('HIT (local) (remote)');
  });

  it('derives task badges for turbo, script-only, and cached tasks', () => {
    const plain = {
      name: 'format',
      taskId: 'web#format',
      command: 'biome format',
      inTurboJson: false,
      cache: false,
      persistent: false,
      interactive: false,
      dependsOn: [],
      sources: [],
    };
    expect(getTaskBadges(plain).map((b) => b.text)).toEqual(['not in turbo.json']);

    const dev = {
      name: 'dev',
      taskId: 'web#dev',
      inTurboJson: true,
      cache: false,
      persistent: true,
      interactive: true,
      dependsOn: [],
      sources: [],
    };
    expect(getTaskBadges(dev).map((b) => b.text)).toEqual(['cache: false', 'persistent', 'interactive', 'no script']);

    const cached = {
      name: 'build',
      taskId: 'web#build',
      command: 'tsc',
      inTurboJson: true,
      cache: true,
      persistent: false,
      interactive: false,
      dependsOn: [],
      sources: [],
    };
    expect(getTaskBadges(cached, makeGraphTask({ cacheStatus: 'HIT', cacheLocal: true })).map((b) => b.text)).toEqual(['cacheable', 'HIT']);
  });

  it('filters and counts external dependencies by type', () => {
    const deps = [
      { name: 'react', range: '^19.0.0', type: 'dependencies' as const, internal: false },
      { name: 'typescript', range: '^5.0.0', type: 'devDependencies' as const, internal: false },
      { name: 'vitest', range: '^5.0.0', type: 'devDependencies' as const, internal: false },
    ];
    expect(countExternalDepTypes(deps)).toEqual([
      ['dependencies', 1],
      ['devDependencies', 2],
    ]);
    expect(filterExternalDeps(deps, 'dev').map((d) => d.name)).toEqual(['typescript', 'vitest']);
    expect(filterExternalDeps(deps, 'REACT').map((d) => d.name)).toEqual(['react']);
  });
});

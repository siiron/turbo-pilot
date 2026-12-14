import { describe, expect, it } from 'vitest';
import {
  applicableCodemods,
  blogUrl,
  codemodDocsUrl,
  detectLegacyConfig,
  FALLBACK_CODEMODS,
  groupVersions,
  isNewer,
  mergeCatalog,
  migrationPlan,
  normalizeVersion,
  parseCodemodCliOutput,
  parseNpmView,
  parseSchemaVersion,
  upgradeKind,
} from '../../src/features/migrate/codemodCatalog';
import { compareSnapshots, diffStats, parseGitStatus, parseRunnerOutput } from '../../src/features/migrate/codemodToolkit';
import { LIST_MARKER, RESULT_MARKER, START_MARKER } from '../../src/features/migrate/runnerScript';
import type { CodemodEntry } from '../../src/features/migrate/protocol';
import { applyCodemodResult, overviewBlocker, resolveDryRunChain } from '../../src/features/migrate/wizardHelpers';

const names = (list: { name: string }[]) => list.map((t) => t.name);

describe('applicableCodemods (mirrors @turbo/codemod migrate)', () => {
  it('1.13 -> 2.x reruns idempotent 1.x transforms and adds all 2.x ones, sorted by introducedIn', () => {
    expect(names(applicableCodemods(FALLBACK_CODEMODS, '1.13.4', '2.11.8'))).toEqual([
      'add-package-manager',
      'create-turbo-config',
      'migrate-env-var-dependencies',
      // set-default-outputs (1.7.0) is not idempotent and older than "from": excluded
      'stabilize-env-mode',
      'transform-env-literals-to-wildcards',
      'clean-globs',
      'add-package-names',
      'migrate-dot-env',
      'rename-output-mode',
      'rename-pipeline',
      'stabilize-ui',
      'update-schema-json-url',
      'update-versioned-schema-json',
    ]);
  });

  it('within a major only includes transforms in (from, to]', () => {
    expect(names(applicableCodemods(FALLBACK_CODEMODS, '1.6.0', '1.10.0'))).toEqual(['set-default-outputs', 'stabilize-env-mode', 'transform-env-literals-to-wildcards']);
    expect(names(applicableCodemods(FALLBACK_CODEMODS, '2.0.0', '2.5.0'))).toEqual([]);
    expect(names(applicableCodemods(FALLBACK_CODEMODS, '2.5.0', '2.8.0'))).toEqual(['update-versioned-schema-json']);
  });

  it('handles prerelease targets and from == to', () => {
    expect(names(applicableCodemods(FALLBACK_CODEMODS, '1.13.4', '2.0.0-canary.0'))).toContain('rename-pipeline');
    expect(applicableCodemods(FALLBACK_CODEMODS, '2.11.8', '2.11.8')).toEqual([]);
  });

  it('accepts ranges and garbage gracefully', () => {
    expect(names(applicableCodemods(FALLBACK_CODEMODS, '^1.13.0', 'v2.0.0'))).toContain('rename-pipeline');
    expect(applicableCodemods(FALLBACK_CODEMODS, 'nope', '2.0.0')).toEqual([]);
  });
});

describe('migrationPlan', () => {
  it('always appends update-versioned-schema-json for targets >= 2.7.5 (like codemod migrate)', () => {
    expect(names(migrationPlan(FALLBACK_CODEMODS, '2.8.0', '2.9.0'))).toEqual(['update-versioned-schema-json']);
    expect(names(migrationPlan(FALLBACK_CODEMODS, '2.0.0', '2.5.0'))).toEqual([]);
  });
});

describe('mergeCatalog', () => {
  it('prefers live metadata and keeps fallback-only entries', () => {
    const merged = mergeCatalog([{ name: 'rename-pipeline', description: 'live', introducedIn: '2.0.0-canary.0', idempotent: true }, { name: 'brand-new', description: 'x', introducedIn: '3.0.0', idempotent: false }]);
    expect(merged.find((t) => t.name === 'rename-pipeline')!.description).toBe('live');
    expect(merged.at(-1)!.name).toBe('brand-new');
    expect(merged.length).toBe(FALLBACK_CODEMODS.length + 1);
    expect(mergeCatalog(undefined).length).toBe(FALLBACK_CODEMODS.length);
  });
});

describe('versions', () => {
  it('normalizes versions and ranges', () => {
    expect(normalizeVersion('^1.13.0')).toBe('1.13.0');
    expect(normalizeVersion('v2.1.3')).toBe('2.1.3');
    expect(normalizeVersion('2.1')).toBe('2.1.0');
    expect(normalizeVersion('latest')).toBeUndefined();
  });

  it('classifies upgrades', () => {
    expect(upgradeKind('1.13.4', '2.11.8')).toBe('major');
    expect(upgradeKind('2.1.0', '2.11.8')).toBe('minor');
    expect(upgradeKind('2.11.7', '2.11.8')).toBe('patch');
    expect(upgradeKind('2.11.8', '2.11.8')).toBe('none');
    expect(upgradeKind('2.11.8', '2.0.0')).toBe('downgrade');
    expect(upgradeKind(undefined, '2.0.0')).toBe('unknown');
    expect(isNewer('2.11.8', '2.11.7')).toBe(true);
    expect(isNewer('2.11.8', '^2.11.8')).toBe(false);
  });

  it('parses npm view output and groups by major, newest first', () => {
    const v = parseNpmView({ versions: ['1.13.4', '2.0.0', '2.11.8', '2.12.0-canary.1', '1.0.0', 'garbage'], 'dist-tags': { latest: '2.11.8', canary: '2.12.0-canary.1' } });
    expect(v.latest).toBe('2.11.8');
    expect(v.canary).toBe('2.12.0-canary.1');
    expect(v.all[0]).toBe('2.12.0-canary.1');
    expect(groupVersions(v.all)).toEqual([
      { label: '2.x', versions: ['2.11.8', '2.0.0'] },
      { label: '1.x', versions: ['1.13.4', '1.0.0'] },
    ]);
    expect(groupVersions(v.all, true)[0].versions[0]).toBe('2.12.0-canary.1');
    expect(parseNpmView({ versions: '1.0.0' }).all).toEqual(['1.0.0']);
  });

  it('builds links', () => {
    expect(codemodDocsUrl('rename-pipeline')).toBe('https://turborepo.com/docs/reference/turbo-codemod#rename-pipeline');
    expect(blogUrl('2.5.3')).toBe('https://turborepo.com/blog/turbo-2-5');
    expect(blogUrl('2.5.3-canary.1')).toBeUndefined();
  });
});

function entry(partial: Partial<CodemodEntry> & Pick<CodemodEntry, 'name'>): CodemodEntry {
  return {
    description: '',
    introducedIn: '2.0.0',
    idempotent: true,
    docsUrl: '',
    selected: true,
    status: 'pending',
    ...partial,
  };
}

describe('wizardHelpers', () => {
  it('blocks overview until target/from/git are ready', () => {
    expect(overviewBlocker({ targetVersion: undefined, effectiveFrom: '1.0.0', git: { status: 'clean', files: [] }, force: false, applyStatus: 'idle' })).toMatch(/target/);
    expect(overviewBlocker({ targetVersion: '2.0.0', effectiveFrom: undefined, git: { status: 'clean', files: [] }, force: false, applyStatus: 'idle' })).toMatch(/current turbo/);
    expect(overviewBlocker({ targetVersion: '2.0.0', effectiveFrom: '1.0.0', git: { status: 'dirty', files: [] }, force: false, applyStatus: 'idle' })).toMatch(/uncommitted/);
    expect(overviewBlocker({ targetVersion: '2.0.0', effectiveFrom: '1.0.0', git: { status: 'dirty', files: [] }, force: true, applyStatus: 'idle' })).toBeUndefined();
  });

  it('resolves dry-run chains for full selection and named targets', () => {
    const a = entry({ name: 'a' });
    const b = entry({ name: 'b' });
    const c = entry({ name: 'c', selected: false });
    expect(resolveDryRunChain([a, b, c], [a, b])).toEqual({ chain: [a, b], isFull: true });
    expect(resolveDryRunChain([a, b, c], [a, b], 'b')?.chain.map((x) => x.name)).toEqual(['a', 'b']);
    expect(resolveDryRunChain([a, b, c], [a, b], 'missing')).toBeUndefined();
    const onlyB = entry({ name: 'b' });
    const unselectedA = entry({ name: 'a', selected: false });
    expect(resolveDryRunChain([unselectedA, onlyB, c], [], 'b')?.chain.map((x) => x.name)).toEqual(['b']);
  });

  it('maps transform results onto codemod entries', () => {
    const c = entry({ name: 'rename-pipeline' });
    expect(applyCodemodResult(c, { name: 'rename-pipeline', changes: {} }, [], 'previewed')).toBe('no-changes');
    expect(applyCodemodResult(c, { name: 'rename-pipeline', changes: {}, fatalError: 'boom' }, [], 'applied')).toBe('failed');
    expect(c.error).toBe('boom');
    expect(
      applyCodemodResult(c, undefined, [{ path: 'turbo.json', additions: 1, deletions: 0, kind: 'modified' }], 'previewed'),
    ).toBe('previewed');
  });
});

describe('turbo.json inspection', () => {
  it('reads versions from $schema urls', () => {
    expect(parseSchemaVersion('https://v2-7-5.turborepo.dev/schema.json')).toEqual({ version: '2.7.5', label: 'v2.7.5' });
    expect(parseSchemaVersion('https://turbo.build/schema.v1.json')!.label).toMatch(/v1/);
    expect(parseSchemaVersion('https://turbo.build/schema.json')!.label).toMatch(/unversioned/);
    expect(parseSchemaVersion(undefined)).toBeUndefined();
  });

  it('detects legacy 1.x configuration', () => {
    const keys = detectLegacyConfig({
      globalDependencies: ['$TOKEN'],
      globalDotEnv: ['.env'],
      experimentalUI: true,
      pipeline: { build: { dependsOn: ['^build', '$API'], outputMode: 'full', dotEnv: ['.env'] } },
    } as any).map((f) => f.key);
    expect(keys).toEqual(['pipeline', 'globalDotEnv', 'experimentalUI', 'outputMode', 'dotEnv', '$env']);
    expect(detectLegacyConfig({ tasks: { build: { outputs: ['dist/**'] } } })).toEqual([]);
  });
});

describe('output parsing', () => {
  it('parses runner marker lines and keeps the rest as log', () => {
    const out = [
      ' INFO  Renaming `pipeline` key',
      `${START_MARKER}{"name":"rename-pipeline"}`,
      `${RESULT_MARKER}{"name":"rename-pipeline","changes":{"turbo.json":{"action":"modified","additions":1,"deletions":1}}}`,
      `${LIST_MARKER}[{"name":"a","description":"d","introducedIn":"1.0.0","idempotent":true}]`,
    ].join('\r\n');
    const p = parseRunnerOutput(out);
    expect(p.started).toEqual(['rename-pipeline']);
    expect(p.results[0].changes['turbo.json'].action).toBe('modified');
    expect(p.list![0].name).toBe('a');
    expect(p.log).toContain('Renaming');
  });

  it('parses @turbo/codemod CLI output (fallback path)', () => {
    const out = [
      '\u001b[1m INFO \u001b[22m Renaming `pipeline` key in turbo.json to `tasks` (dry run)',
      ' SKIPPED  turbo.json (dry run)',
      ' SKIPPED  packages\\utils\\turbo.json (dry run)',
      ' MODIFIED  package.json',
      ' UNCHANGED  apps/web/package.json',
      ' ERROR  turbo.jsonc EACCES: permission denied',
      'Results:',
      '│ turbo.json                │ \'skipped\' │ 1         │ 1         │ \'None\' │',
    ].join('\n');
    expect(parseCodemodCliOutput(out)).toEqual({
      files: [
        { file: 'turbo.json', action: 'skipped' },
        { file: 'packages/utils/turbo.json', action: 'skipped' },
        { file: 'package.json', action: 'modified' },
        { file: 'apps/web/package.json', action: 'unchanged' },
        { file: 'turbo.jsonc', action: 'error', message: 'EACCES: permission denied' },
      ],
      fatal: undefined,
    });
    expect(parseCodemodCliOutput(' ERROR  No turbo.json or turbo.jsonc found at /x. Is the path correct?').fatal).toMatch(/No turbo.json/);
  });

  it('parses git status --porcelain --branch', () => {
    expect(parseGitStatus('## main...origin/main [ahead 1]\n M turbo.json\n?? new file.txt\n')).toEqual({
      status: 'dirty',
      branch: 'main',
      files: [
        { code: ' M', path: 'turbo.json' },
        { code: '??', path: 'new file.txt' },
      ],
    });
    expect(parseGitStatus('## No commits yet on main\n')).toEqual({ status: 'clean', files: [], branch: 'main' });
  });
});

describe('diffs', () => {
  it('counts line additions / deletions', () => {
    expect(diffStats('a\nb\nc', 'a\nB\nc\nd')).toEqual({ additions: 2, deletions: 1 });
    expect(diffStats('a\r\nb', 'a\nb')).toEqual({ additions: 0, deletions: 0 });
    expect(diffStats(undefined, 'x\ny')).toEqual({ additions: 2, deletions: 0 });
  });

  it('compares snapshots', () => {
    const before = new Map([
      ['turbo.json', '{\n  "pipeline": {}\n}'],
      ['package.json', '{}'],
      ['old.json', '1'],
    ]);
    const after = new Map([
      ['turbo.json', '{\n  "tasks": {}\n}'],
      ['package.json', '{}'],
      ['packages/a/turbo.json', '{}'],
    ]);
    expect(compareSnapshots(before, after)).toEqual([
      { path: 'old.json', additions: 0, deletions: 1, kind: 'deleted' },
      { path: 'packages/a/turbo.json', additions: 1, deletions: 0, kind: 'created' },
      { path: 'turbo.json', additions: 1, deletions: 1, kind: 'modified' },
    ]);
  });
});

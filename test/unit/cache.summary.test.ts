import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeStats,
  describeRun,
  diffRuns,
  formatBytes,
  formatDuration,
  parseRunSummary,
  RawRunSummary,
  RawTaskSummary,
  rootFromSummaryPath,
  splitCommand,
  taskLogFileName,
  taskStatus,
  timeAgo,
  toView,
} from '../../src/features/cache/summary';

const ROOT = path.resolve('/repo');
const SUMMARY_PATH = path.join(ROOT, '.turbo', 'runs', 'abc.json');

function task(over: Partial<RawTaskSummary> & { taskId: string }): RawTaskSummary {
  const [pkg, t] = over.taskId.split('#');
  return {
    task: t,
    package: pkg,
    hash: 'h-' + over.taskId,
    inputs: { 'package.json': 'aaa' },
    hashOfExternalDependencies: 'ext1',
    cache: { local: false, remote: false, status: 'MISS', timeSaved: 0 },
    command: 'echo hi',
    outputs: null,
    logFile: `packages\\${pkg}\\.turbo\\turbo-${t}.log`,
    directory: `packages\\${pkg}`,
    dependencies: [],
    dependents: [],
    resolvedTaskDefinition: { cache: true, outputs: [] },
    expandedOutputs: [],
    environmentVariables: { specified: { env: [], passThroughEnv: null }, configured: [], inferred: [], passthrough: null },
    execution: { startTime: 1000, endTime: 1500, exitCode: 0 },
    ...over,
  };
}

function summary(over: Partial<RawRunSummary> = {}, tasks: RawTaskSummary[] = []): RawRunSummary {
  return {
    id: 'abc',
    version: '1',
    turboVersion: '2.11.8',
    monorepo: true,
    globalCacheInputs: { files: {}, hashOfExternalDependencies: 'g1' },
    execution: {
      command: 'turbo run build lint',
      repoPath: '',
      success: 2,
      failed: 0,
      cached: 1,
      attempted: 2,
      startTime: 900,
      endTime: 2000,
      exitCode: 0,
    },
    packages: ['a', 'b'],
    envMode: 'strict',
    scm: { type: 'git', sha: 'deadbeef', branch: 'main' },
    tasks,
    ...over,
  };
}

describe('run summary parsing', () => {
  it('rejects JSON without tasks', () => {
    expect(() => parseRunSummary('{"id":"x"}')).toThrow(/tasks/);
  });

  it('parses a real turbo 2.11 summary shape', () => {
    const raw = parseRunSummary(JSON.stringify(summary({}, [task({ taskId: 'a#build' })])));
    expect(raw.tasks).toHaveLength(1);
  });

  it('derives the repo root from the summary path', () => {
    expect(rootFromSummaryPath(SUMMARY_PATH)).toBe(ROOT);
  });

  it('classifies task status', () => {
    expect(taskStatus(task({ taskId: 'a#b', cache: { status: 'HIT', source: 'LOCAL', timeSaved: 10 } }))).toBe('HIT');
    expect(taskStatus(task({ taskId: 'a#b' }))).toBe('MISS');
    expect(taskStatus(task({ taskId: 'a#b', execution: { startTime: 1, endTime: 2, exitCode: 3, error: 'boom' } }))).toBe('FAILED');
    expect(taskStatus(task({ taskId: 'a#b', execution: undefined }))).toBe('SKIPPED');
  });

  it('splits the command into tasks', () => {
    expect(splitCommand('turbo run build lint')).toEqual({ short: 'build lint', tasks: ['build', 'lint'] });
    expect(splitCommand('turbo run build --filter web --continue=always').tasks).toEqual(['build']);
    expect(splitCommand('turbo run test --summarize lint').tasks).toEqual(['test', 'lint']);
    expect(splitCommand(undefined).tasks).toEqual([]);
  });

  it('builds a view with absolute paths and stats', () => {
    const raw = summary({}, [
      task({ taskId: 'a#build', cache: { status: 'HIT', source: 'LOCAL', timeSaved: 830 }, execution: { startTime: 1000, endTime: 1002, exitCode: 0 } }),
      task({ taskId: 'b#lint', execution: { startTime: 1000, endTime: 1700, exitCode: 3, error: 'exited (3)' } }),
      task({ taskId: 'b#build' }),
    ]);
    const v = toView(raw, SUMMARY_PATH);
    expect(v.root).toBe(ROOT);
    expect(v.taskNames).toEqual(['build', 'lint']);
    expect(v.durationMs).toBe(1100);
    expect(v.success).toBe(false);
    const a = v.tasks.find((t) => t.taskId === 'a#build')!;
    expect(a.status).toBe('HIT');
    expect(a.cacheSource).toBe('LOCAL');
    expect(a.durationMs).toBe(2);
    expect(a.directory).toBe(path.resolve(ROOT, 'packages/a'));
    expect(a.logFile).toBe(path.resolve(ROOT, 'packages/a/.turbo/turbo-build.log'));
    expect(v.stats).toMatchObject({ total: 3, cached: 1, failed: 1, executed: 2, timeSaved: 830 });
    expect(v.stats.hitRate).toBeCloseTo(1 / 3);
    expect(describeRun(v)).toBe('3 tasks · 1 cached · 1 failed · 1.10s');
  });

  it('handles empty runs', () => {
    expect(computeStats([])).toMatchObject({ total: 0, hitRate: 0 });
  });
});

describe('formatting', () => {
  it('formats durations', () => {
    expect(formatDuration(undefined)).toBe('–');
    expect(formatDuration(44)).toBe('44ms');
    expect(formatDuration(2699)).toBe('2.70s');
    expect(formatDuration(12_340)).toBe('12.3s');
    expect(formatDuration(125_000)).toBe('2m 5s');
    expect(formatDuration(3_900_000)).toBe('1h 5m');
  });
  it('formats relative time', () => {
    const now = 10_000_000;
    expect(timeAgo(now - 5_000, now)).toBe('just now');
    expect(timeAgo(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(timeAgo(now - 3 * 3_600_000, now)).toBe('3 hours ago');
  });
  it('formats bytes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(47 * 1024)).toBe('47 KB');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
  });
  it('encodes colons in log file names like turbo', () => {
    expect(taskLogFileName('build')).toBe('turbo-build.log');
    expect(taskLogFileName('build:types')).toBe('turbo-build$colon$types.log');
  });
});

describe('diffRuns', () => {
  it('reports hash, input, env and membership changes', () => {
    const base = summary({ id: 'old' }, [
      task({ taskId: 'a#build', hash: 'h1', inputs: { 'src/a.ts': '1', 'src/b.ts': '1' } }),
      task({ taskId: 'a#lint', hash: 'same' }),
      task({ taskId: 'gone#build' }),
    ]);
    const target = summary({ id: 'new', globalCacheInputs: { files: { '.env': 'x' }, hashOfExternalDependencies: 'g2' } }, [
      task({
        taskId: 'a#build',
        hash: 'h2',
        inputs: { 'src/a.ts': '2', 'src/c.ts': '1' },
        environmentVariables: { configured: ['NODE_ENV=abc'], inferred: [], passthrough: null },
      }),
      task({ taskId: 'a#lint', hash: 'same' }),
      task({ taskId: 'new#build' }),
    ]);
    const d = diffRuns(base, target);
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 1 });
    expect(d.tasks[0].taskId).toBe('a#build');
    expect(d.tasks[0].inputs).toEqual([
      { file: 'src/a.ts', change: 'modified' },
      { file: 'src/b.ts', change: 'removed' },
      { file: 'src/c.ts', change: 'added' },
    ]);
    expect(d.tasks[0].envChanges).toEqual([{ file: 'NODE_ENV', change: 'added' }]);
    expect(d.globalInputs).toEqual([{ file: '.env', change: 'added' }]);
    expect(d.globalExternalDepsChanged).toBe(true);
    expect(d.tasks.find((t) => t.taskId === 'gone#build')?.kind).toBe('removed');
    expect(d.tasks.find((t) => t.taskId === 'new#build')?.kind).toBe('added');
  });
});

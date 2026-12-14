import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cacheDirs, clearDir, dirStats } from '../../src/features/cache/localCache';
import { detectRemoteCache, turboConfigDirs, vercelAuthFiles } from '../../src/features/cache/remoteCache';
import { parseDaemonStatus } from '../../src/features/cache/daemon';
import { splitArgs, stripTurboPrefix } from '../../src/features/cache/args';
import {
  daemonSectionDescription,
  localSectionDescription,
  remoteSectionDescription,
  resolveSummaryPath,
  resolveTaskLogTarget,
  taskDescription,
} from '../../src/features/cache/cacheViewPresentation';
import type { RemoteCacheStatus } from '../../src/features/cache/remoteCache';
import { SummaryStore } from '../../src/features/cache/summaryStore';

const SECRET = 'super-secret-token-value';

describe('remote cache detection', () => {
  const home = path.resolve('/home/u');
  const files: Record<string, Record<string, unknown>> = {};
  const read = (f: string) => files[path.normalize(f)];

  it('locates the global config per platform', () => {
    expect(turboConfigDirs({ platform: 'win32', env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, home })[0]).toBe(path.join('C:\\Users\\u\\AppData\\Roaming', 'turborepo'));
    expect(turboConfigDirs({ platform: 'darwin', env: {}, home })[0]).toBe(path.join(home, 'Library', 'Application Support', 'turborepo'));
    expect(turboConfigDirs({ platform: 'linux', env: {}, home })[0]).toBe(path.join(home, '.config', 'turborepo'));
    expect(turboConfigDirs({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x' }, home })[0]).toBe(path.join('/x', 'turborepo'));
    expect(vercelAuthFiles({ platform: 'linux', env: {}, home })[0]).toBe(path.join(home, '.local', 'share', 'com.vercel.cli', 'auth.json'));
  });

  it('reports not logged in / not linked by default', () => {
    const s = detectRemoteCache('/repo', {}, { platform: 'linux', env: {}, home }, read);
    expect(s).toMatchObject({ loggedIn: false, linked: false, apiUrl: 'https://vercel.com', selfHosted: false, enabled: true });
  });

  it('detects a token in the global config without exposing it', () => {
    files[path.normalize(path.join(home, '.config', 'turborepo', 'config.json'))] = { token: SECRET };
    files[path.normalize(path.join('/repo', '.turbo', 'config.json'))] = { teamid: 'team_1', teamslug: 'acme', apiurl: 'https://cache.example.com' };
    const s = detectRemoteCache('/repo', { remoteCache: { signature: true } }, { platform: 'linux', env: {}, home }, read);
    expect(s).toMatchObject({ loggedIn: true, tokenSource: 'turboConfig', linked: true, teamSlug: 'acme', teamId: 'team_1', teamSource: 'repoConfig', selfHosted: true, signature: true });
    expect(s.apiUrl).toBe('https://cache.example.com');
    expect(JSON.stringify(s)).not.toContain(SECRET);
  });

  it('prefers environment variables', () => {
    const s = detectRemoteCache('/repo', { remoteCache: { enabled: false } }, { platform: 'linux', env: { TURBO_TOKEN: SECRET, TURBO_TEAM: 'envteam', TURBO_REMOTE_CACHE_SIGNATURE_KEY: SECRET }, home }, read);
    expect(s).toMatchObject({ loggedIn: true, tokenSource: 'env', teamSlug: 'envteam', teamSource: 'env', enabled: false });
    expect(s.envFlags).toEqual(['TURBO_REMOTE_CACHE_SIGNATURE_KEY']);
    expect(JSON.stringify(s)).not.toContain(SECRET);
  });

  it('falls back to Vercel CLI auth and turbo.json remoteCache settings', () => {
    const vercelAuth = path.normalize(path.join(home, '.local', 'share', 'com.vercel.cli', 'auth.json'));
    const isolatedRead = (f: string) => (path.normalize(f) === vercelAuth ? { token: SECRET } : undefined);
    const s = detectRemoteCache(
      '/repo',
      { remoteCache: { teamSlug: 'json-team', apiUrl: 'https://cache.internal.test', loginUrl: 'https://login.internal.test' } },
      { platform: 'linux', env: {}, home },
      isolatedRead,
    );
    expect(s).toMatchObject({
      loggedIn: true,
      tokenSource: 'vercelCli',
      linked: true,
      teamSlug: 'json-team',
      teamSource: 'turboJson',
      apiUrl: 'https://cache.internal.test',
      apiUrlSource: 'turboJson',
      selfHosted: true,
      loginUrl: 'https://login.internal.test',
    });
    expect(JSON.stringify(s)).not.toContain(SECRET);
  });
});

describe('local cache', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-cache-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('resolves cache dirs from turbo.json and env', () => {
    expect(cacheDirs('/r', {}, {})[0]).toEqual({ path: path.join('/r', '.turbo', 'cache'), kind: 'default' });
    expect(cacheDirs('/r', { cacheDir: '.cache/t' }, {})[0]).toEqual({ path: path.resolve('/r', '.cache/t'), kind: 'configured' });
    expect(cacheDirs('/r', {}, { TURBO_CACHE_DIR: '/abs' })[0].path).toBe(path.resolve('/abs'));
    expect(cacheDirs('/r', {}, {})[1].kind).toBe('legacy');
  });

  it('computes size and entries, then clears', async () => {
    const dir = path.join(tmp, 'cache');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'abc.tar.zst'), 'x'.repeat(100));
    fs.writeFileSync(path.join(dir, 'abc-meta.json'), '{}');
    fs.writeFileSync(path.join(dir, 'sub', 'def.tar.zst'), 'y'.repeat(50));
    const s = await dirStats(dir);
    expect(s).toMatchObject({ exists: true, bytes: 152, files: 3, entries: 2 });
    await clearDir(dir);
    expect(fs.existsSync(dir)).toBe(true);
    expect(await dirStats(dir)).toMatchObject({ exists: true, bytes: 0, entries: 0 });
    expect((await dirStats(path.join(tmp, 'missing'))).exists).toBe(false);
  });

  it('lists run summaries newest first and skips invalid files', async () => {
    const runs = path.join(tmp, 'repo', '.turbo', 'runs');
    fs.mkdirSync(runs, { recursive: true });
    const mk = (id: string, start: number) =>
      JSON.stringify({ id, execution: { command: 'turbo run build', startTime: start, endTime: start + 10, exitCode: 0 }, tasks: [{ taskId: 'a#build', task: 'build', package: 'a', hash: id, execution: { startTime: start, endTime: start + 5, exitCode: 0 } }] });
    fs.writeFileSync(path.join(runs, 'one.json'), mk('one', 1000));
    fs.writeFileSync(path.join(runs, 'two.json'), mk('two', 2000));
    fs.writeFileSync(path.join(runs, 'bad.json'), '{nope');
    const store = new SummaryStore();
    const res = await store.list(path.join(tmp, 'repo'));
    expect(res.total).toBe(3);
    expect(res.summaries.map((s) => s.view.id)).toEqual(['two', 'one']);
    expect(res.errors).toHaveLength(1);
    const prev = await store.previousFor(res.summaries[0], path.join(tmp, 'repo'));
    expect(prev?.view.id).toBe('one');
  });
});

describe('daemon status parsing', () => {
  it('parses the not-running JSON error', () => {
    expect(parseDaemonStatus('{"error":"daemon is not running, run `turbo daemon start` to start it"}\n')).toMatchObject({ running: false, message: expect.stringContaining('not running') });
  });
  it('parses a running status', () => {
    const s = parseDaemonStatus('• turbo 2.11.8\n{\n  "uptime_ms": 65000,\n  "log_file": "/tmp/turbod.log",\n  "pid_file": "/tmp/turbod.pid",\n  "sock_file": "/tmp/turbod.sock"\n}');
    expect(s).toMatchObject({ running: true, uptimeMs: 65000, logFile: '/tmp/turbod.log' });
  });
  it('treats connection errors as not running', () => {
    expect(parseDaemonStatus('', '  x unable to connect: unable to connect to daemon after 5 retries')).toMatchObject({ running: false });
  });
  it('reports unknown output', () => {
    expect(parseDaemonStatus('', "error: unrecognized subcommand 'daemon'")).toMatchObject({ unknown: true });
  });
});

describe('argument splitting', () => {
  it('splits with quotes', () => {
    expect(splitArgs('turbo run build --filter="web app" \'x y\'')).toEqual(['turbo', 'run', 'build', '--filter=web app', 'x y']);
    expect(splitArgs('  ')).toEqual([]);
    expect(splitArgs('a "" b')).toEqual(['a', '', 'b']);
  });
  it('strips turbo invocation prefixes', () => {
    expect(stripTurboPrefix(['npx', 'turbo', 'run', 'build'])).toEqual(['run', 'build']);
    expect(stripTurboPrefix(['pnpm', 'exec', 'turbo', 'ls'])).toEqual(['ls']);
    expect(stripTurboPrefix(['turbo', 'info'])).toEqual(['info']);
    expect(stripTurboPrefix(['run', 'build'])).toEqual(['run', 'build']);
  });
});

describe('cache view presentation helpers', () => {
  const remote = (over: Partial<RemoteCacheStatus> = {}): RemoteCacheStatus => ({
    loggedIn: false,
    linked: false,
    apiUrl: 'https://vercel.com',
    apiUrlSource: 'default',
    selfHosted: false,
    enabled: true,
    signature: false,
    envFlags: [],
    ...over,
  });

  it('describes remote, local and daemon section status', () => {
    expect(remoteSectionDescription(remote({ enabled: false }))).toBe('disabled in turbo.json');
    expect(remoteSectionDescription(remote({ loggedIn: true, linked: true, teamSlug: 'acme' }))).toBe('connected · acme');
    expect(remoteSectionDescription(remote({ loggedIn: true, linked: true, selfHosted: true }))).toBe('connected (self-hosted)');
    expect(remoteSectionDescription(remote({ loggedIn: true }))).toBe('logged in · not linked');
    expect(remoteSectionDescription(remote({ linked: true }))).toBe('linked · not logged in');
    expect(remoteSectionDescription(remote())).toBe('not connected');

    expect(localSectionDescription([], true)).toBe('calculating…');
    expect(
      localSectionDescription([{ path: '/r/.turbo/cache', kind: 'default', stats: { exists: true, bytes: 1024, entries: 2, files: 2 } }], false),
    ).toBe('1.0 KB · 2 entries');
    expect(localSectionDescription([{ path: '/r/.turbo/cache', kind: 'default', stats: { exists: false, bytes: 0, entries: 0, files: 0 } }], false)).toBe('empty');

    expect(daemonSectionDescription(undefined, true)).toBe('checking…');
    expect(daemonSectionDescription({ running: true }, false)).toBe('running');
    expect(daemonSectionDescription({ running: false, unknown: true }, false)).toBe('unknown');
    expect(daemonSectionDescription({ running: false }, false)).toBe('not running');
  });

  it('formats task descriptions and resolves command arguments', () => {
    expect(
      taskDescription({
        taskId: 'web#build',
        task: 'build',
        package: 'web',
        hash: 'h',
        status: 'HIT',
        cacheSource: 'LOCAL',
        timeSaved: 1500,
        durationMs: 20,
        directory: '/r/apps/web',
        inputs: {},
        outputs: [],
        expandedOutputs: [],
        env: { configured: [], inferred: [], passthrough: [], specified: [] },
        dependencies: [],
        dependents: [],
        definition: {},
      }),
    ).toBe('cache hit (local) · 20ms · saved 1.50s');

    expect(resolveSummaryPath('a.json')).toBe('a.json');
    expect(resolveSummaryPath({ fsPath: 'u.json' })).toBe('u.json');
    expect(resolveSummaryPath({ kind: 'run', summary: { path: 'r.json' } })).toBe('r.json');
    expect(resolveSummaryPath({ kind: 'task', summary: { path: 't.json' } })).toBe('t.json');
    expect(resolveSummaryPath({ path: 'p.json' })).toBe('p.json');
    expect(resolveSummaryPath(null)).toBeUndefined();

    expect(resolveTaskLogTarget('/abs/log')).toEqual({ logFile: '/abs/log', label: 'log' });
    expect(resolveTaskLogTarget('web#build', [{ name: 'web', absPath: '/repo/apps/web' }])?.logFile).toMatch(/turbo-build\.log$/);
    expect(resolveTaskLogTarget({ kind: 'task', task: { taskId: 'web#build', directory: '/repo/apps/web', task: 'build' } })?.label).toBe('web#build');
    expect(resolveTaskLogTarget({ logFile: '/x.log', taskId: 'web#lint' })).toEqual({ logFile: '/x.log', label: 'web#lint' });
    expect(resolveTaskLogTarget({ fsPath: '/u.log' })).toEqual({ logFile: '/u.log', label: 'u.log' });
  });
});

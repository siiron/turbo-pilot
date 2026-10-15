import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTurboRoots, getPackageTasks, loadWorkspace } from '../../src/core/workspaceLoader';
import { extractJson } from '../../src/core/process';

const fixture = path.resolve(__dirname, '../../fixtures/sample-monorepo');

describe('workspaceLoader', () => {
  it('finds the turbo root', async () => {
    expect(await findTurboRoots(path.resolve(__dirname, '../../fixtures'))).toEqual([fixture]);
  });

  it('loads packages, dependency graph and tasks', async () => {
    const ws = await loadWorkspace(fixture);
    expect(ws.packageManager).toBe('npm');
    expect(ws.packages.map((p) => p.name)).toEqual(['//', '@repo/config', '@repo/ui', 'docs', 'web']);
    const web = ws.packages.find((p) => p.name === 'web')!;
    expect(web.dependencies).toEqual(['@repo/ui']);
    const ui = ws.packages.find((p) => p.name === '@repo/ui')!;
    expect(ui.dependents).toEqual(['docs', 'web']);
    expect(ws.taskNames).toEqual(['build', 'dev', 'lint', 'test', 'typecheck']);
    const tasks = getPackageTasks(ws, web);
    expect(tasks.map((t) => t.taskName)).toEqual(['build', 'dev', 'lint', 'test']);
    expect(tasks[0].definition?.outputs).toEqual(['dist/**']);
  });
});

describe('extractJson', () => {
  it('skips banner lines', () => {
    expect(extractJson('• turbo 2.11.8\n{"a":{"b":"}"}}\ntrailing')).toEqual({ a: { b: '}' } });
  });
});

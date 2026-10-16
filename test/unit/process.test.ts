import { describe, expect, it } from 'vitest';
import { spawnProcess } from '../../src/core/process';

const node = process.execPath;

describe('spawnProcess', () => {
  it('keeps only the tail of stdout when maxBuffer is set, but streams everything', async () => {
    let streamed = 0;
    const res = await spawnProcess(node, ['-e', 'for (let i = 0; i < 2000; i++) console.log("line" + i)'], {
      cwd: process.cwd(),
      maxBuffer: 100,
      onStdout: (c) => (streamed += c.length),
    });
    expect(res.code).toBe(0);
    expect(res.stdout.length).toBeLessThanOrEqual(100);
    expect(res.stdout.trim().endsWith('line1999')).toBe(true);
    expect(streamed).toBeGreaterThan(10_000);
  });

  it('kills the process on abort and resolves', async () => {
    const ac = new AbortController();
    const started = Date.now();
    const p = spawnProcess(node, ['-e', 'setTimeout(() => {}, 60000)'], { cwd: process.cwd(), signal: ac.signal });
    setTimeout(() => ac.abort(), 300);
    const res = await p;
    expect(res.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  it('does not leave abort listeners on a reused signal', async () => {
    const ac = new AbortController();
    let added = 0;
    let removed = 0;
    const signal = ac.signal;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...a: Parameters<typeof add>) => (added++, add(...a))) as typeof add;
    signal.removeEventListener = ((...a: Parameters<typeof remove>) => (removed++, remove(...a))) as typeof remove;
    for (let i = 0; i < 3; i++) await spawnProcess(node, ['-e', '0'], { cwd: process.cwd(), signal });
    expect(added).toBe(3);
    expect(removed).toBe(3);
  });
});

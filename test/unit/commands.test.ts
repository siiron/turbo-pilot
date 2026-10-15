import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { joinArgs, parseCustomCommand, pruneArgs, pushHistory, validateOutDir } from '../../src/features/commands/commandArgs';
import { splitArgs } from '../../src/features/cache/args';

describe('prune args', () => {
  it('builds the default docker prune', () => {
    expect(pruneArgs({ scopes: ['web', 'docs'], docker: true, production: false, useGitignore: true, outDir: 'out' })).toEqual(['prune', 'web', 'docs', '--docker']);
  });
  it('adds optional flags', () => {
    expect(pruneArgs({ scopes: ['web'], docker: false, production: true, useGitignore: false, outDir: 'dist/pruned' })).toEqual([
      'prune',
      'web',
      '--production',
      '--use-gitignore=false',
      '--out-dir=dist/pruned',
    ]);
  });
  it('validates the output dir', () => {
    const root = path.resolve('/repo');
    expect(validateOutDir(root, '')).toMatch(/Enter/);
    expect(validateOutDir(root, '.')).toMatch(/root/);
    expect(validateOutDir(root, '..')).toMatch(/contain/);
    expect(validateOutDir(root, 'out')).toBeUndefined();
    expect(validateOutDir(root, '../pruned')).toBeUndefined();
  });
});

describe('custom command', () => {
  it('normalizes input', () => {
    expect(parseCustomCommand('npx turbo run build --filter=web')).toEqual(['run', 'build', '--filter=web']);
    expect(parseCustomCommand('  ls --output=json ')).toEqual(['ls', '--output=json']);
  });
  it('round-trips quoting', () => {
    const args = ['run', 'build', '--filter=web app', 'say "hi"', 'C:\\x y\\z'];
    expect(splitArgs(joinArgs(args))).toEqual(args);
    expect(joinArgs(['run', 'build'])).toBe('run build');
  });
  it('keeps a most-recent-first, deduplicated, bounded history', () => {
    expect(pushHistory(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(pushHistory(['a'], '  ')).toEqual(['a']);
    expect(pushHistory(['a', 'b', 'c'], 'd', 3)).toEqual(['d', 'a', 'b']);
  });
});

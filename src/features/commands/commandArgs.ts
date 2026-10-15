// Pure helpers for the misc commands (no vscode import; unit tested).
import path from 'node:path';
import { splitArgs, stripTurboPrefix } from '../cache/args';

export interface PruneOptions {
  scopes: string[];
  docker: boolean;
  production: boolean;
  useGitignore: boolean;
  outDir: string;
}

/** Build the `turbo prune` argument list. */
export function pruneArgs(o: PruneOptions): string[] {
  const args = ['prune', ...o.scopes];
  if (o.docker) args.push('--docker');
  if (o.production) args.push('--production');
  if (!o.useGitignore) args.push('--use-gitignore=false');
  if (o.outDir && o.outDir !== 'out') args.push(`--out-dir=${o.outDir}`);
  return args;
}

/** Validate an --out-dir value relative to the repo root. Returns an error message or undefined. */
export function validateOutDir(root: string, value: string): string | undefined {
  const v = value.trim();
  if (!v) return 'Enter an output directory';
  const abs = path.resolve(root, v);
  if (!path.relative(root, abs)) return 'The output directory cannot be the repository root';
  const up = path.relative(abs, root);
  if (!up.startsWith('..') && !path.isAbsolute(up)) return 'The output directory cannot contain the repository';
  return undefined;
}

export const HISTORY_LIMIT = 25;

/** Most-recent-first history with `entry` moved/added to the front. */
export function pushHistory(history: readonly string[], entry: string, limit = HISTORY_LIMIT): string[] {
  const e = entry.trim();
  if (!e) return [...history];
  return [e, ...history.filter((h) => h !== e)].slice(0, limit);
}

/** Normalize user input ("npx turbo run build", "turbo build", "run build") into turbo args. */
export function parseCustomCommand(input: string): string[] {
  return stripTurboPrefix(splitArgs(input.trim()));
}

/** Inverse of splitArgs: quote arguments containing whitespace or quotes. */
export function joinArgs(args: string[]): string {
  return args.map((a) => (a === '' || /[\s"']/.test(a) ? `"${a.replace(/(["\\])/g, '\\$1')}"` : a)).join(' ');
}

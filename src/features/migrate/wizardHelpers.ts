// Pure helpers for the migrate wizard (no vscode imports).
import type { TransformResult } from './codemodToolkit';
import type { CodemodEntry, FileChange, GitInfo, WizardState } from './protocol';

/** Status assigned when a transform changed files (preview vs real apply). */
export type ChangedStatus = 'previewed' | 'applied';

export function overviewBlocker(opts: {
  targetVersion: string | undefined;
  effectiveFrom: string | undefined;
  git: GitInfo;
  force: boolean;
  applyStatus: WizardState['applyStatus'];
}): string | undefined {
  if (!opts.targetVersion) return 'Choose a target version.';
  if (!opts.effectiveFrom) return 'Could not detect the current turbo version: enter it manually.';
  if (opts.git.status === 'dirty' && !opts.force && opts.applyStatus === 'idle') {
    return 'Your git working tree has uncommitted changes. Commit or stash them, or check "Force".';
  }
  return undefined;
}

/** Map a transform result + file list onto a codemod entry's status/error. Returns the new status. */
export function applyCodemodResult(
  c: CodemodEntry,
  result: TransformResult | undefined,
  files: FileChange[],
  changedStatus: ChangedStatus,
): CodemodEntry['status'] {
  c.files = files;
  const fileErr = result ? Object.entries(result.changes).find(([, v]) => v.error) : undefined;
  if (result?.fatalError) {
    c.status = 'failed';
    c.error = result.fatalError;
    return c.status;
  }
  if (fileErr) {
    c.status = 'failed';
    c.error = `${fileErr[0]}: ${fileErr[1].error}`;
    return c.status;
  }
  c.status = files.length ? changedStatus : 'no-changes';
  c.error = undefined;
  return c.status;
}

export interface DryRunChain {
  chain: CodemodEntry[];
  /** True when the chain matches the full selected set (drives combined preview). */
  isFull: boolean;
}

/** Resolve which codemods to dry-run for a named target or the full selection. */
export function resolveDryRunChain(codemods: CodemodEntry[], selected: CodemodEntry[], name?: string): DryRunChain | undefined {
  const pending = selected.filter((c) => !c.done);
  if (!name) {
    if (!pending.length) return undefined;
    return { chain: pending, isFull: true };
  }
  const target = codemods.find((c) => c.name === name);
  if (!target) return undefined;
  const idx = codemods.indexOf(target);
  const chain = codemods.filter((c, i) => i <= idx && (c.selected || c === target) && !c.done);
  if (!chain.length) return undefined;
  const isFull = chain.length === pending.length && chain.every((c, i) => pending[i] === c);
  return { chain, isFull };
}

export function formatApplyLogLine(c: CodemodEntry): { text: string; kind: 'err' | 'ok' } {
  const failed = c.status === 'failed';
  if (failed) return { text: `✗ ${c.name}: ${c.error}`, kind: 'err' };
  if (c.files?.length) return { text: `✓ ${c.name}: ${c.files.map((f) => f.path).join(', ')}`, kind: 'ok' };
  return { text: `✓ ${c.name}: no changes needed`, kind: 'ok' };
}

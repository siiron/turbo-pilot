// Run Options webview state, pure helpers (no vscode/DOM imports), and action contract.
import { buildRunArgs, compactFlags, defaultRunOptions, type FlagSpec, type RunOptions } from '../../features/taskRunner/runArgs';
import type { DryRunRow, RunOptionsState, RunOptionsToHost } from '../../features/taskRunner/runOptionsProtocol';

export type DryState =
  | { status: 'idle' }
  | { status: 'loading'; command: string }
  | { status: 'error'; message: string; command: string }
  | { status: 'done'; rows: DryRunRow[]; command: string; packages: string[]; durationMs: number };

export interface UiState {
  optionSearch: string;
  onlyModified: boolean;
  pkgSearch: string;
  collapsed: Record<string, boolean>;
  /** User changed flags/pass-through manually (don't overwrite with remembered options). */
  touched: boolean;
  restoredNote: boolean;
}

export interface RunOptionsViewState {
  st: RunOptionsState;
  opts: RunOptions;
  ui: UiState;
  dry: DryState;
}

export interface RunOptionsRefs {
  preview?: HTMLElement;
  packagesCard?: HTMLElement;
  filterSummary?: HTMLElement;
  flags?: HTMLElement;
  modifiedCount?: HTMLElement;
  dry?: HTMLElement;
  version?: HTMLElement;
  runBtn?: HTMLButtonElement;
  dryBtn?: HTMLButtonElement;
}

export interface RunOptionsActions {
  send(msg: RunOptionsToHost): void;
  saveUi(): void;
  renderAll(): void;
  renderPackages(): void;
  renderFlags(): void;
  renderPreview(): void;
  renderDry(): void;
}

export function createViewState(st: RunOptionsState, persistedUi?: Partial<UiState>): RunOptionsViewState {
  return {
    st,
    opts: defaultRunOptions(st.options),
    ui: {
      optionSearch: '',
      onlyModified: false,
      pkgSearch: '',
      collapsed: { advanced: true, output: true },
      touched: false,
      restoredNote: st.restored,
      ...(persistedUi ?? {}),
    },
    dry: { status: 'idle' },
  };
}

export function flagModified(opts: RunOptions, spec: FlagSpec): boolean {
  return spec.name in compactFlags({ [spec.name]: opts.flags[spec.name] });
}

export function packageHasAnyTask(scripts: readonly string[], tasks: readonly string[]): boolean {
  return tasks.some((t) => scripts.includes(t.includes('#') ? t.slice(t.lastIndexOf('#') + 1) : t));
}

export function previewArgs(opts: RunOptions, defaultArgs: readonly string[]): { main: string[]; defaults: string[]; pass: string[] } {
  const args = buildRunArgs(opts);
  const idx = args.indexOf('--');
  const main = idx < 0 ? args : args.slice(0, idx);
  const pass = idx < 0 ? [] : args.slice(idx);
  const defaults = defaultArgs.filter((a) => !(a.startsWith('--ui') && main.some((m) => m.startsWith('--ui'))) && !main.includes(a));
  return { main, defaults, pass };
}

export function snapshotOptions(opts: RunOptions): RunOptions {
  return JSON.parse(JSON.stringify({ ...opts, flags: compactFlags(opts.flags) }));
}

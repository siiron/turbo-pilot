// Message protocol between the Run Options webview (src/webviews/runOptions) and the host.
// Pure types only — imported by both bundles.
import type { RunOptions } from './runArgs';

export interface RunOptionsPackage {
  name: string;
  relativePath: string;
  isRoot: boolean;
  scripts: string[];
}

export interface RunOptionsState {
  packages: RunOptionsPackage[];
  /** Task names defined in turbo.json. */
  turboTasks: string[];
  /** Script names found in any package (for the "other task" suggestions). */
  scriptNames: string[];
  options: RunOptions;
  /** Display prefix, e.g. ["npx","turbo"]. */
  commandPrefix: string[];
  /** Arguments the host appends to every run (extraRunArgs + --ui default). */
  defaultArgs: string[];
  /** turboConsole.affectedBase setting. */
  affectedBaseSetting: string;
  /** True when options were restored from the last run of the same task(s). */
  restored: boolean;
  workspaceRoot: string;
  turboVersion?: string;
}

export interface DryRunRow {
  taskId: string;
  task: string;
  package: string;
  hash: string;
  cacheStatus: string;
  cacheSource?: string;
  timeSaved: number;
  command: string;
  directory: string;
  /** Absolute path of the package.json for "open". */
  packageJsonPath?: string;
  dependencies: string[];
  dependents: string[];
  outputs: string[];
}

export interface DryRunResultMsg {
  type: 'dryRunResult';
  rows: DryRunRow[];
  command: string;
  turboVersion?: string;
  packages: string[];
  durationMs: number;
}

export type HostToRunOptions =
  | { type: 'init'; state: RunOptionsState }
  | { type: 'dryRunStart'; command: string }
  | DryRunResultMsg
  | { type: 'dryRunError'; message: string; command: string }
  | { type: 'version'; turboVersion: string }
  | { type: 'savedOptions'; key: string; options: RunOptions | undefined };

export type RunOptionsToHost =
  | { type: 'run'; options: RunOptions }
  | { type: 'dryRun'; options: RunOptions }
  | { type: 'copy'; options: RunOptions }
  | { type: 'requestSaved'; tasks: string[] }
  | { type: 'openTurboJson' };

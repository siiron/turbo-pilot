// Types shared by the migrate host controller and the migrate webview (no runtime imports).

export type CodemodStatus = 'pending' | 'running' | 'no-changes' | 'previewed' | 'applied' | 'failed' | 'skipped';
export type StepStatus = 'idle' | 'running' | 'succeeded' | 'failed';

export type WizardStep = 'overview' | 'plan' | 'preview' | 'apply' | 'summary';
export const WIZARD_STEPS: { id: WizardStep; label: string; icon: string }[] = [
  { id: 'overview', label: 'Overview', icon: 'info' },
  { id: 'plan', label: 'Codemods', icon: 'checklist' },
  { id: 'preview', label: 'Preview', icon: 'diff' },
  { id: 'apply', label: 'Apply', icon: 'run-all' },
  { id: 'summary', label: 'Summary', icon: 'pass' },
];

export interface FileChange {
  /** Path relative to the repo root, forward slashes. */
  path: string;
  additions: number;
  deletions: number;
  /** "created" when the file did not exist before. */
  kind: 'modified' | 'created' | 'deleted';
}

export interface CodemodEntry {
  name: string;
  description: string;
  introducedIn: string;
  idempotent: boolean;
  docsUrl: string;
  selected: boolean;
  status: CodemodStatus;
  /** Set once the codemod ran for real (applied or nothing to change). */
  done?: boolean;
  /** Files this codemod changes (from the latest dry run or apply). */
  files?: FileChange[];
  error?: string;
}

export interface VersionInfo {
  /** node_modules/turbo/package.json */
  installed?: string;
  /** `turbo --version` via the resolved binary (skipped when it would download turbo). */
  cli?: string;
  cliSource?: string;
  /** Range in root package.json (devDependencies/dependencies). */
  declared?: string;
  declaredIn?: 'devDependencies' | 'dependencies';
  schemaUrl?: string;
  schemaLabel?: string;
  schemaVersion?: string;
  usesPipeline: boolean;
  legacyFindings: { key: string; message: string }[];
}

export interface RegistryInfo {
  status: 'loading' | 'ok' | 'error';
  error?: string;
  latest?: string;
  canary?: string;
  distTags: Record<string, string>;
  /** Stable versions grouped by major (newest first). */
  groups: { label: string; versions: string[] }[];
  /** Prerelease versions (newest first, capped). */
  prereleases: string[];
}

export interface GitInfo {
  status: 'loading' | 'clean' | 'dirty' | 'not-a-repo' | 'unavailable';
  files: { code: string; path: string }[];
  branch?: string;
}

export type TargetChoice = 'latest' | 'canary' | 'specific';

export interface ApplyLogLine {
  text: string;
  kind?: 'cmd' | 'err' | 'info' | 'ok';
}

export interface WizardState {
  root: string;
  rootName: string;
  packageManager: string;
  step: WizardStep;
  /** Highest step reached (for the stepper). */
  maxStep: number;
  fromVersion?: string;
  /** User override of the detected "from" version. */
  fromOverride?: string;
  targetChoice: TargetChoice;
  specificVersion?: string;
  includePrereleases: boolean;
  force: boolean;
  /** Codemod metadata source. */
  catalogSource: 'live' | 'fallback' | 'loading';
  codemodPackageVersion?: string;
  codemods: CodemodEntry[];
  /** Combined preview result (all selected codemods applied in order to a sandbox copy). */
  combined?: FileChange[];
  previewStatus: StepStatus;
  previewError?: string;
  applyStatus: StepStatus;
  installStatus: StepStatus;
  installError?: string;
  verifyStatus: StepStatus;
  verifyOutput?: string;
  verifyCommand?: string;
  changedFiles?: string[];
  log: ApplyLogLine[];
  startedAt: number;
  completedAt?: number;
}

export interface ViewModel {
  state: WizardState;
  versions: VersionInfo;
  registry: RegistryInfo;
  git: GitInfo;
  /** Resolved target version (from choice). */
  targetVersion?: string;
  /** Effective from version (override or detected). */
  effectiveFrom?: string;
  upgradeKind: string;
  busy?: string;
  installCommand?: string;
  releaseNotesUrl?: string;
  blogUrl?: string;
  upgradeGuideUrl: string;
  releasesUrl: string;
}

export type HostMessage =
  | { type: 'model'; model: ViewModel }
  | { type: 'log'; line: ApplyLogLine }
  | { type: 'busy'; busy?: string };

export type WebviewMessage =
  | { type: 'refresh' }
  | { type: 'goto'; step: WizardStep }
  | { type: 'setTarget'; choice: TargetChoice; version?: string }
  | { type: 'setFrom'; version?: string }
  | { type: 'setPrereleases'; on: boolean }
  | { type: 'setForce'; on: boolean }
  | { type: 'toggleCodemod'; name: string; on: boolean }
  | { type: 'selectAll'; on: boolean }
  | { type: 'dryRun'; name?: string }
  | { type: 'openDiff'; name?: string; path: string }
  | { type: 'openRepoFile'; path: string }
  | { type: 'apply' }
  | { type: 'install' }
  | { type: 'verify'; kind: 'ls' | 'dry' }
  | { type: 'finish' }
  | { type: 'cancel' }
  | { type: 'clearLog' }
  | { type: 'reset' }
  | { type: 'openScm' };

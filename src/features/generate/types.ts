// Types shared by the extension host and the Generate webview (no runtime code, no vscode import).

export type PromptType =
  | 'input'
  | 'password'
  | 'number'
  | 'confirm'
  | 'list'
  | 'rawlist'
  | 'expand'
  | 'checkbox'
  | 'editor'
  | string;

export interface PromptChoice {
  /** Label shown to the user. */
  name: string;
  /** JSON-serialisable value (string form when the original value is not serialisable). */
  value: unknown;
  /** Original value type (to know whether `value` can be passed as text). */
  valueType: 'string' | 'number' | 'boolean' | 'other';
  key?: string;
  checked?: boolean;
  disabled?: boolean;
  separator?: boolean;
  /** Index in the original choices array (separators included) — used for --args encoding. */
  index: number;
}

export interface PromptInfo {
  name: string;
  type: PromptType;
  message: string;
  default?: unknown;
  /** True when `default` was a function that could not be evaluated statically. */
  dynamicDefault?: boolean;
  choices?: PromptChoice[];
  /** True when `choices` was a function that could not be evaluated statically. */
  dynamicChoices?: boolean;
  /** `when` is a function: can't be bypassed via --args, turbo asks it in the terminal. */
  conditional?: boolean;
  /** `when: false` — never asked. */
  hidden?: boolean;
  hasValidate?: boolean;
  hasFilter?: boolean;
  pageSize?: number;
}

export interface GeneratorInfo {
  /** Stable id: `${workspace}/${name}` */
  id: string;
  name: string;
  description?: string;
  /** "root" or the package name that owns the config (turbo's naming). */
  workspace: string;
  /** Absolute path of the config file. */
  configPath: string;
  /** Config path relative to the repo root (forward slashes). */
  configRelPath: string;
  /** Directory relative paths in actions are resolved against. */
  destBasePath: string;
  prompts: PromptInfo[];
  /** `prompts` is a function (dynamic): the generator must run interactively. */
  dynamicPrompts?: boolean;
  /** Name to pass to `turbo gen <name>` (qualified with the workspace when ambiguous). */
  runName: string;
  /** Set when the generator can't be addressed unambiguously by turbo. */
  ambiguous?: boolean;
}

export interface ConfigLoadError {
  configPath: string;
  configRelPath: string;
  workspace: string;
  message: string;
}

export interface DiscoveryResult {
  generators: GeneratorInfo[];
  errors: ConfigLoadError[];
  /** Config files found (also those that failed to load). */
  configs: string[];
  /** Warnings collected while loading (e.g. stubbed modules). */
  warnings: string[];
}

export interface WorkspacePackageInfo {
  name: string;
  relativePath: string;
  isRoot: boolean;
  /** "app" when under an apps-like folder, otherwise "package". */
  kind: 'app' | 'package';
}

export interface WorkspaceGenOptions {
  name: string;
  type: 'app' | 'package';
  method: 'empty' | 'copy';
  /** Workspace package name or GitHub URL. */
  copySource?: string;
  examplePath?: string;
  destination?: string;
  showAllDependencies?: boolean;
  dependencies?: string[];
  dependencyType?: 'dependencies' | 'devDependencies' | 'peerDependencies';
}

export interface GenerateState {
  loading: boolean;
  root?: string;
  repoName?: string;
  packageManager?: string;
  discovery?: DiscoveryResult;
  packages: WorkspacePackageInfo[];
  workspaceGlobs: string[];
  /** Explorer folder the panel was opened for (relative to root, forward slashes). */
  folder?: string;
  /** Package that contains `folder`. */
  folderPackage?: string;
  /** Generator to select ("workspace" = built-in). */
  select?: string;
  noWorkspace?: boolean;
}

export type HostMessage =
  | { type: 'state'; state: GenerateState }
  | { type: 'select'; id: string; folder?: string; folderPackage?: string }
  | { type: 'running'; label: string }
  | { type: 'finished'; ok: boolean; files: string[]; label: string };

export type WebviewMessage =
  | { type: 'refresh' }
  | { type: 'generate'; generatorId: string; answers: Record<string, unknown>; interactive?: boolean }
  | { type: 'generateWorkspace'; options: WorkspaceGenOptions }
  | { type: 'createGenerator' }
  | { type: 'copyCommand'; text: string };

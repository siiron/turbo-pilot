/** Name used by Turborepo for the workspace root package. */
export const ROOT_PACKAGE = '//';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface TurboPackage {
  /** package.json "name" (or "//" for the workspace root). */
  name: string;
  /** Path relative to the workspace root, using forward slashes ("" for root). */
  relativePath: string;
  /** Absolute directory path. */
  absPath: string;
  packageJsonPath: string;
  /** Package-level turbo.json (Package Configurations), if present. */
  turboJsonPath?: string;
  version?: string;
  isRoot: boolean;
  scripts: Record<string, string>;
  /** Names of internal (workspace) packages this package depends on. */
  dependencies: string[];
  /** Names of internal packages that depend on this package. */
  dependents: string[];
  /** All declared external + internal deps (name -> range), merged from deps/devDeps/peerDeps. */
  allDependencies: Record<string, string>;
}

/** A task definition from turbo.json "tasks" (or legacy "pipeline"). */
export interface TurboTaskDefinition {
  dependsOn?: string[];
  outputs?: string[];
  inputs?: string[];
  cache?: boolean;
  persistent?: boolean;
  interactive?: boolean;
  interruptible?: boolean;
  env?: string[];
  passThroughEnv?: string[];
  outputLogs?: string;
  with?: string[];
  description?: string;
  [key: string]: unknown;
}

export interface TurboJson {
  $schema?: string;
  extends?: string[];
  tasks?: Record<string, TurboTaskDefinition>;
  /** turbo 1.x */
  pipeline?: Record<string, TurboTaskDefinition>;
  globalDependencies?: string[];
  globalEnv?: string[];
  globalPassThroughEnv?: string[];
  ui?: 'tui' | 'stream';
  remoteCache?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A task as it applies to a specific package (what the tree shows). */
export interface PackageTask {
  packageName: string;
  taskName: string;
  /** "pkg#task" */
  taskId: string;
  /** Script command from package.json, if any. */
  command?: string;
  /** Effective turbo.json definition (package-specific "pkg#task" key wins over "task"). */
  definition?: TurboTaskDefinition;
  /** The turbo.json key that defined it, e.g. "build" or "web#build". */
  definitionKey?: string;
  /** True when the task is defined in turbo.json (turbo will orchestrate it). */
  inTurboJson: boolean;
}

export interface TurboWorkspace {
  /** Absolute path of the monorepo root (directory with root turbo.json). */
  root: string;
  turboJsonPath: string;
  turboJson: TurboJson;
  /** Raw text of turbo.json (for offset lookups). */
  turboJsonText: string;
  packageManager: PackageManager;
  /** Version declared in root package.json for "turbo" (range), if any. */
  turboVersionRange?: string;
  /** Packages sorted by name; includes the root package ("//") first. */
  packages: TurboPackage[];
  /** Task names defined in turbo.json (keys without "pkg#" prefix, deduped). */
  taskNames: string[];
}

/** Shared task metadata fields produced by both `turbo run --dry=json` and `--summarize`. */
export interface TurboTaskMeta {
  command: string;
  cliArguments: string[];
  outputs: string[] | null;
  excludedOutputs: string[] | null;
  logFile: string;
  directory: string;
  dependencies: string[];
  dependents: string[];
  with?: string[];
  resolvedTaskDefinition: Record<string, unknown>;
  expandedOutputs: string[];
  framework: string;
  envMode: string;
}

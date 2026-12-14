// Pure codemod metadata + version logic (no vscode import; unit tested).
import semver from 'semver';
import type { TurboJson } from '../../core/types';

export interface CodemodInfo {
  /** Transform name, e.g. "rename-pipeline". */
  name: string;
  description: string;
  /** turbo version the transform was introduced for, e.g. "2.0.0-canary.0". */
  introducedIn: string;
  /** Whether it is safe to re-run (defaults to true in @turbo/codemod). */
  idempotent: boolean;
}

/** The transform that `@turbo/codemod migrate` always runs last (it no-ops below 2.7.5). */
const VERSIONED_SCHEMA_TRANSFORM = 'update-versioned-schema-json';

/**
 * Static fallback table generated from @turbo/codemod@2.11.8 (dist/transforms/*.js metadata:
 * `{ name, description, introducedIn, idempotent }`). Live metadata from the installed
 * package is preferred at runtime; this is used when it cannot be downloaded.
 */
export const FALLBACK_CODEMODS: CodemodInfo[] = [
  { name: 'add-package-manager', description: 'Set the `devEngines.packageManager` key in root `package.json` file', introducedIn: '1.1.0', idempotent: true },
  { name: 'create-turbo-config', description: 'Create the `turbo.json` file from an existing "turbo" key in `package.json`', introducedIn: '1.1.0', idempotent: true },
  { name: 'migrate-env-var-dependencies', description: 'Migrate environment variable dependencies from "dependsOn" to "env" in `turbo.json`', introducedIn: '1.5.0', idempotent: true },
  { name: 'set-default-outputs', description: 'Add the "outputs" key with defaults where it is missing in `turbo.json`', introducedIn: '1.7.0', idempotent: false },
  { name: 'stabilize-env-mode', description: 'Rewrite experimentalPassThroughEnv and experimentalGlobalPassThroughEnv', introducedIn: '1.10.0', idempotent: true },
  { name: 'transform-env-literals-to-wildcards', description: 'Rewrite env fields to distinguish wildcards from literals', introducedIn: '1.10.0', idempotent: true },
  { name: 'clean-globs', description: "Automatically clean up invalid globs from your 'turbo.json' file", introducedIn: '1.11.0', idempotent: true },
  { name: 'add-package-names', description: 'Ensure all packages have a name in their package.json', introducedIn: '2.0.0-canary.0', idempotent: true },
  { name: 'migrate-dot-env', description: 'Migrate the "dotEnv" entries to "inputs" in `turbo.json`', introducedIn: '2.0.0-canary.0', idempotent: true },
  { name: 'rename-output-mode', description: 'Rename the "outputMode" key to "outputLogs" in `turbo.json`', introducedIn: '2.0.0-canary.0', idempotent: true },
  { name: 'rename-pipeline', description: 'Rename the "pipeline" key to "tasks" in `turbo.json`', introducedIn: '2.0.0-canary.0', idempotent: true },
  { name: 'stabilize-ui', description: 'Rename the "experimentalUI" key to "ui" in `turbo.json`', introducedIn: '2.0.0-canary.0', idempotent: true },
  {
    name: 'update-schema-json-url',
    description: 'Update the "$schema" property in turbo.json from "https://turborepo.dev/schema.v1.json" to "https://turborepo.dev/schema.v2.json"',
    introducedIn: '2.0.0',
    idempotent: true,
  },
  {
    name: VERSIONED_SCHEMA_TRANSFORM,
    description: 'Update the "$schema" property in turbo.json to use the versioned subdomain format (e.g., https://v2-7-5.turborepo.dev/schema.json)',
    introducedIn: '2.7.5',
    idempotent: true,
  },
];

const DOCS_BASE = 'https://turborepo.com/docs/reference/turbo-codemod';
export const UPGRADE_GUIDE_URL = 'https://turborepo.com/docs/crafting-your-repository/upgrading';
export const RELEASES_URL = 'https://github.com/vercel/turborepo/releases';

export function codemodDocsUrl(name: string): string {
  return `${DOCS_BASE}#${name}`;
}

export function releaseNotesUrl(version: string): string {
  return `${RELEASES_URL}/tag/v${version}`;
}

/** Blog post for a minor release (turborepo.com/blog/turbo-2-5); only for stable x.y.0+ versions. */
export function blogUrl(version: string): string | undefined {
  const v = semver.parse(version);
  if (!v || v.prerelease.length) return undefined;
  return `https://turborepo.com/blog/turbo-${v.major}-${v.minor}`;
}

/** Normalize anything semver-ish ("^1.13.0", "v2.0.1", "2.1") to a version string. */
export function normalizeVersion(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const trimmed = input.trim().replace(/^v/, '');
  const exact = semver.valid(trimmed);
  if (exact) return exact;
  if (semver.validRange(trimmed)) {
    const min = semver.minVersion(trimmed);
    if (min) return min.version;
  }
  return semver.coerce(trimmed)?.version;
}

/**
 * Codemods that `@turbo/codemod migrate` would run for from -> to. Mirrors the package's own
 * selection logic: a transform applies when `from < introducedIn <= to`; idempotent transforms
 * additionally re-run for the whole "from" major when crossing majors (from 1.x -> 2.x reruns
 * everything after 1.0.0). Sorted by introducedIn (stable for equal versions).
 */
export function applicableCodemods(all: readonly CodemodInfo[], fromVersion: string, toVersion: string): CodemodInfo[] {
  const from = normalizeVersion(fromVersion);
  const to = normalizeVersion(toVersion);
  if (!from || !to) return [];
  const fromMajor = semver.major(from);
  const crossMajor = fromMajor !== semver.major(to);
  const base = crossMajor ? `${fromMajor}.0.0` : from;
  const list = all.filter((t) => {
    if (!semver.valid(t.introducedIn)) return false;
    const inRange = semver.gt(t.introducedIn, from) && semver.lte(t.introducedIn, to);
    const rerun = (t.idempotent ?? true) && semver.gt(t.introducedIn, base) && semver.lte(t.introducedIn, to);
    return inRange || rerun;
  });
  return list
    .map((t, i) => ({ t, i }))
    .sort((a, b) => semver.compare(a.t.introducedIn, b.t.introducedIn) || a.i - b.i)
    .map((x) => x.t);
}

/**
 * The plan the wizard proposes: applicable codemods, plus `update-versioned-schema-json`
 * (which `migrate` always runs at the end) when the target supports versioned schema URLs.
 */
export function migrationPlan(all: readonly CodemodInfo[], fromVersion: string, toVersion: string): CodemodInfo[] {
  const plan = applicableCodemods(all, fromVersion, toVersion);
  const to = normalizeVersion(toVersion);
  const schema = all.find((t) => t.name === VERSIONED_SCHEMA_TRANSFORM);
  if (schema && to && semver.gte(to, schema.introducedIn) && !plan.some((t) => t.name === schema.name)) plan.push(schema);
  return plan;
}

/** Merge live metadata over the fallback table (live wins, unknown fallback entries kept). */
export function mergeCatalog(live: readonly CodemodInfo[] | undefined, fallback: readonly CodemodInfo[] = FALLBACK_CODEMODS): CodemodInfo[] {
  if (!live?.length) return [...fallback];
  const byName = new Map(fallback.map((t) => [t.name, t]));
  for (const t of live) byName.set(t.name, { ...t, idempotent: t.idempotent ?? true });
  return [...byName.values()].sort((a, b) => {
    const va = semver.valid(a.introducedIn) ? a.introducedIn : '0.0.0';
    const vb = semver.valid(b.introducedIn) ? b.introducedIn : '0.0.0';
    return semver.compare(va, vb) || a.name.localeCompare(b.name);
  });
}

/** Version encoded in a turbo.json `$schema` URL, e.g. https://v2-7-5.turborepo.dev/schema.json -> 2.7.5. */
export function parseSchemaVersion(schema: string | undefined): { version?: string; label: string } | undefined {
  if (!schema) return undefined;
  const versioned = schema.match(/https?:\/\/v(\d+)-(\d+)-(\d+)([a-zA-Z0-9-]*)\.turborepo\.(?:dev|com)\/schema\.json/);
  if (versioned) {
    const pre = versioned[4] ? versioned[4].replace(/^-/, '-') : '';
    const version = `${versioned[1]}.${versioned[2]}.${versioned[3]}${pre}`;
    return { version: semver.valid(version) ?? `${versioned[1]}.${versioned[2]}.${versioned[3]}`, label: `v${versioned[1]}.${versioned[2]}.${versioned[3]}${pre}` };
  }
  const major = schema.match(/schema\.v(\d+)\.json/);
  if (major) return { label: `v${major[1]}.x (unpinned)` };
  if (/schema\.json$/.test(schema)) return { label: 'unversioned (latest)' };
  return { label: 'custom' };
}

export interface LegacyFinding {
  key: string;
  message: string;
}

/** Detect turbo 1.x-only configuration in a (root or package) turbo.json. */
export function detectLegacyConfig(json: TurboJson | undefined): LegacyFinding[] {
  if (!json || typeof json !== 'object') return [];
  const out: LegacyFinding[] = [];
  if (json.pipeline && !json.tasks) out.push({ key: 'pipeline', message: '`pipeline` was renamed to `tasks` in Turborepo 2.0' });
  if ('globalDotEnv' in json) out.push({ key: 'globalDotEnv', message: '`globalDotEnv` was removed in 2.0 (use `globalDependencies`)' });
  if ('experimentalUI' in json) out.push({ key: 'experimentalUI', message: '`experimentalUI` was renamed to `ui` in 2.0' });
  const keys = collectLegacyTaskKeys((json.tasks ?? json.pipeline ?? {}) as Record<string, Record<string, unknown>>);
  if (keys.has('outputMode')) out.push({ key: 'outputMode', message: '`outputMode` was renamed to `outputLogs` in 2.0' });
  if (keys.has('dotEnv')) out.push({ key: 'dotEnv', message: '`dotEnv` was removed in 2.0 (use `inputs`)' });
  if (keys.has('$dependsOn') || (json.globalDependencies ?? []).some((d) => d.startsWith('$'))) {
    out.push({ key: '$env', message: '`$ENV_VAR` entries in `dependsOn`/`globalDependencies` should move to `env`/`globalEnv`' });
  }
  return out;
}

function collectLegacyTaskKeys(tasks: Record<string, Record<string, unknown>>): Set<string> {
  const keys = new Set<string>();
  for (const def of Object.values(tasks)) {
    if (!def || typeof def !== 'object') continue;
    if ('outputMode' in def) keys.add('outputMode');
    if ('dotEnv' in def) keys.add('dotEnv');
    if (Array.isArray(def.dependsOn) && def.dependsOn.some((d) => typeof d === 'string' && d.startsWith('$'))) {
      keys.add('$dependsOn');
    }
  }
  return keys;
}

// ---------------------------------------------------------------------------------------------
// npm versions

export interface VersionGroup {
  label: string;
  versions: string[];
}

export interface TurboVersions {
  latest?: string;
  canary?: string;
  distTags: Record<string, string>;
  /** All versions, newest first. */
  all: string[];
}

/** Parse `npm view turbo versions dist-tags --json`. */
export function parseNpmView(json: unknown): TurboVersions {
  const obj = (json ?? {}) as { versions?: string[] | string; 'dist-tags'?: Record<string, string> };
  const raw = Array.isArray(obj.versions) ? obj.versions : typeof obj.versions === 'string' ? [obj.versions] : [];
  const all = raw.filter((v) => semver.valid(v)).sort(semver.rcompare);
  const distTags = obj['dist-tags'] ?? {};
  return { latest: distTags.latest, canary: distTags.canary, distTags, all };
}

/** Group versions by major (newest first); prereleases only when requested. */
export function groupVersions(all: readonly string[], includePrereleases = false): VersionGroup[] {
  const groups = new Map<number, string[]>();
  for (const v of [...all].sort(semver.rcompare)) {
    const parsed = semver.parse(v);
    if (!parsed) continue;
    if (parsed.prerelease.length && !includePrereleases) continue;
    const list = groups.get(parsed.major) ?? [];
    list.push(v);
    groups.set(parsed.major, list);
  }
  return [...groups.entries()].sort((a, b) => b[0] - a[0]).map(([major, versions]) => ({ label: `${major}.x`, versions }));
}

export type UpgradeKind = 'none' | 'downgrade' | 'patch' | 'minor' | 'major' | 'prerelease' | 'unknown';

export function upgradeKind(from: string | undefined, to: string | undefined): UpgradeKind {
  const f = normalizeVersion(from);
  const t = normalizeVersion(to);
  if (!f || !t) return 'unknown';
  if (semver.eq(f, t)) return 'none';
  if (semver.lt(t, f)) return 'downgrade';
  const diff = semver.diff(f, t);
  if (diff === 'major' || diff === 'premajor') return 'major';
  if (diff === 'minor' || diff === 'preminor') return 'minor';
  if (diff === 'patch' || diff === 'prepatch') return 'patch';
  return 'prerelease';
}

/** True when `latest` is newer than `current` (both normalized; invalid -> false). */
export function isNewer(latest: string | undefined, current: string | undefined): boolean {
  const l = normalizeVersion(latest);
  const c = normalizeVersion(current);
  return !!l && !!c && semver.gt(l, c);
}

// ---------------------------------------------------------------------------------------------
// @turbo/codemod CLI output parsing (fallback path when the package cannot be loaded directly)

export type FileAction = 'modified' | 'unchanged' | 'skipped' | 'error';

export interface CliFileResult {
  file: string;
  action: FileAction;
  message?: string;
}

/**
 * Parse the human output of `@turbo/codemod transform`, i.e. lines like
 * ` MODIFIED  turbo.json`, ` UNCHANGED  package.json (dry run)`, ` ERROR  turbo.json boom`.
 */
export function parseCodemodCliOutput(output: string): { files: CliFileResult[]; fatal?: string } {
  // eslint-disable-next-line no-control-regex
  const clean = output.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
  const files: CliFileResult[] = [];
  let fatal: string | undefined;
  const seen = new Map<string, CliFileResult>();
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(/^(MODIFIED|UNCHANGED|SKIPPED|ERROR)\s+(.*?)(?:\s+\(dry run\))?$/);
    if (!m) continue;
    const action = m[1].toLowerCase() as FileAction;
    const rest = m[2].trim();
    if (action === 'error') {
      // Either "<file> <message>" (file write error) or an abort reason.
      const fm = rest.match(/^(\S+\.(?:json|jsonc|ya?ml))\s+(.*)$/);
      if (fm) {
        const r = { file: fm[1].replace(/\\/g, '/'), action, message: fm[2] };
        seen.set(r.file, r);
      } else fatal = rest;
      continue;
    }
    const r = { file: rest.replace(/\\/g, '/'), action };
    seen.set(r.file, r);
  }
  files.push(...seen.values());
  return { files, fatal };
}

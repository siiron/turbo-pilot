// Remote cache (Vercel / self-hosted) status detection. Pure Node (no vscode import).
//
// SECURITY: this module only ever reports *whether* a token exists and where it came from.
// Token values are never returned, logged or displayed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_API_URL = 'https://vercel.com';

export interface RemoteCacheEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}

export function currentEnv(): RemoteCacheEnv {
  return { platform: process.platform, env: process.env, home: os.homedir() };
}

/** Directory turbo uses for its global config (`dirs::config_dir()/turborepo`). */
export function turboConfigDirs(e: RemoteCacheEnv): string[] {
  const out: string[] = [];
  if (e.env.TURBO_CONFIG_DIR_PATH) out.push(e.env.TURBO_CONFIG_DIR_PATH);
  if (e.platform === 'win32') {
    const appData = e.env.APPDATA ?? path.join(e.home, 'AppData', 'Roaming');
    out.push(path.join(appData, 'turborepo'));
  } else if (e.platform === 'darwin') {
    out.push(path.join(e.home, 'Library', 'Application Support', 'turborepo'));
    out.push(path.join(e.home, '.config', 'turborepo'));
  } else {
    out.push(path.join(e.env.XDG_CONFIG_HOME || path.join(e.home, '.config'), 'turborepo'));
  }
  return [...new Set(out)];
}

/** Vercel CLI auth files (turbo 2 can reuse a Vercel CLI login). */
export function vercelAuthFiles(e: RemoteCacheEnv): string[] {
  let dataDir: string;
  if (e.platform === 'win32') dataDir = e.env.APPDATA ?? path.join(e.home, 'AppData', 'Roaming');
  else if (e.platform === 'darwin') dataDir = path.join(e.home, 'Library', 'Application Support');
  else dataDir = e.env.XDG_DATA_HOME || path.join(e.home, '.local', 'share');
  const base = path.join(dataDir, 'com.vercel.cli');
  return [path.join(base, 'auth.json'), path.join(base, 'Data', 'auth.json')];
}

export type TokenSource = 'env' | 'turboConfig' | 'vercelCli';

export interface RemoteCacheStatus {
  loggedIn: boolean;
  tokenSource?: TokenSource;
  /** File the token was found in (never the token itself). */
  tokenFile?: string;
  linked: boolean;
  teamSlug?: string;
  teamId?: string;
  /** Where the team came from. */
  teamSource?: 'env' | 'repoConfig' | 'turboJson';
  apiUrl: string;
  apiUrlSource: 'default' | 'env' | 'repoConfig' | 'turboJson' | 'globalConfig';
  selfHosted: boolean;
  loginUrl?: string;
  /** remoteCache.enabled from turbo.json (default true). */
  enabled: boolean;
  signature: boolean;
  /** TURBO_REMOTE_ONLY / TURBO_REMOTE_CACHE_READ_ONLY / TURBO_CACHE env flags in effect. */
  envFlags: string[];
  /** `.turbo/config.json` path in the repo, if it exists. */
  repoConfigPath?: string;
  /** Global turbo config path, if it exists. */
  globalConfigPath?: string;
}

type ReadJson = (file: string) => Record<string, unknown> | undefined;

export const readJsonFile: ReadJson = (file) => {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
};

/** Case-insensitive key lookup (turbo has used both `teamslug` and `teamSlug`). */
function getKey(obj: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!obj) return undefined;
  const lower = new Map(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of keys) {
    const v = lower.get(k.toLowerCase());
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
}

function hasToken(obj: Record<string, unknown> | undefined): boolean {
  return !!getKey(obj, 'token');
}

/**
 * Compute remote cache status.
 * @param root monorepo root
 * @param turboJson parsed root turbo.json (for `remoteCache` / `global.remoteCache`)
 */
export function detectRemoteCache(
  root: string,
  turboJson: Record<string, unknown> | undefined,
  e: RemoteCacheEnv = currentEnv(),
  readJson: ReadJson = readJsonFile,
): RemoteCacheStatus {
  const env = e.env;
  const rcFromJson = ((turboJson?.remoteCache ?? (turboJson?.global as any)?.remoteCache) ?? {}) as Record<string, unknown>;

  // Token
  let loggedIn = false;
  let tokenSource: TokenSource | undefined;
  let tokenFile: string | undefined;
  let globalConfigPath: string | undefined;
  let globalConfig: Record<string, unknown> | undefined;
  for (const dir of turboConfigDirs(e)) {
    const file = path.join(dir, 'config.json');
    const json = readJson(file);
    if (json) {
      globalConfigPath ??= file;
      globalConfig ??= json;
      if (!loggedIn && hasToken(json)) {
        loggedIn = true;
        tokenSource = 'turboConfig';
        tokenFile = file;
      }
    }
  }
  if (env.TURBO_TOKEN?.trim()) {
    loggedIn = true;
    tokenSource = 'env';
    tokenFile = undefined;
  }
  if (!loggedIn) {
    for (const file of vercelAuthFiles(e)) {
      if (hasToken(readJson(file))) {
        loggedIn = true;
        tokenSource = 'vercelCli';
        tokenFile = file;
        break;
      }
    }
  }

  // Repo link
  const repoConfigFile = path.join(root, '.turbo', 'config.json');
  const repoConfig = readJson(repoConfigFile);
  let teamSlug: string | undefined;
  let teamId: string | undefined;
  let teamSource: RemoteCacheStatus['teamSource'];
  if (env.TURBO_TEAM?.trim() || env.TURBO_TEAMID?.trim()) {
    teamSlug = env.TURBO_TEAM?.trim() || undefined;
    teamId = env.TURBO_TEAMID?.trim() || undefined;
    teamSource = 'env';
  } else if (getKey(repoConfig, 'teamslug', 'teamid')) {
    teamSlug = getKey(repoConfig, 'teamslug');
    teamId = getKey(repoConfig, 'teamid');
    teamSource = 'repoConfig';
  } else if (getKey(rcFromJson, 'teamSlug', 'teamId')) {
    teamSlug = getKey(rcFromJson, 'teamSlug');
    teamId = getKey(rcFromJson, 'teamId');
    teamSource = 'turboJson';
  }

  // API URL
  let apiUrl = DEFAULT_API_URL;
  let apiUrlSource: RemoteCacheStatus['apiUrlSource'] = 'default';
  const candidates: Array<[string | undefined, RemoteCacheStatus['apiUrlSource']]> = [
    [env.TURBO_API, 'env'],
    [getKey(repoConfig, 'apiurl'), 'repoConfig'],
    [getKey(rcFromJson, 'apiUrl'), 'turboJson'],
    [getKey(globalConfig, 'apiurl'), 'globalConfig'],
  ];
  for (const [v, src] of candidates) {
    if (v?.trim()) {
      apiUrl = v.trim();
      apiUrlSource = src;
      break;
    }
  }
  const selfHosted = !/^https?:\/\/(?:[\w-]+\.)*vercel\.com\/?$/i.test(apiUrl);

  const envFlags: string[] = [];
  for (const k of ['TURBO_REMOTE_ONLY', 'TURBO_REMOTE_CACHE_READ_ONLY', 'TURBO_CACHE', 'TURBO_PREFLIGHT', 'TURBO_REMOTE_CACHE_SIGNATURE_KEY']) {
    if (env[k]?.trim()) envFlags.push(k === 'TURBO_REMOTE_CACHE_SIGNATURE_KEY' ? k : `${k}=${env[k]!.trim()}`);
  }

  return {
    loggedIn,
    tokenSource,
    tokenFile,
    linked: !!(teamSlug || teamId),
    teamSlug,
    teamId,
    teamSource,
    apiUrl,
    apiUrlSource,
    selfHosted,
    loginUrl: getKey(rcFromJson, 'loginUrl') ?? getKey(repoConfig, 'loginurl'),
    enabled: rcFromJson.enabled !== false,
    signature: rcFromJson.signature === true,
    envFlags,
    repoConfigPath: repoConfig ? repoConfigFile : undefined,
    globalConfigPath,
  };
}

export function describeTokenSource(s: RemoteCacheStatus): string {
  switch (s.tokenSource) {
    case 'env':
      return 'TURBO_TOKEN environment variable';
    case 'turboConfig':
      return 'turbo global config';
    case 'vercelCli':
      return 'Vercel CLI login';
    default:
      return 'none';
  }
}

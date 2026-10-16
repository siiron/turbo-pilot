// Local filesystem cache helpers (pure Node, no vscode import).
import fs from 'node:fs';
import path from 'node:path';

export interface CacheDir {
  path: string;
  /** "configured" = turbo.json cacheDir / TURBO_CACHE_DIR; "default" = .turbo/cache; "legacy" = node_modules/.cache/turbo */
  kind: 'default' | 'configured' | 'legacy';
}

/** Cache directories turbo may use for this repo (existing or not). */
export function cacheDirs(root: string, turboJson: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv = process.env): CacheDir[] {
  const configured = env.TURBO_CACHE_DIR?.trim() || (turboJson?.cacheDir as string | undefined) || ((turboJson?.global as any)?.cacheDir as string | undefined);
  const out: CacheDir[] = [];
  if (configured && typeof configured === 'string') out.push({ path: path.resolve(root, configured), kind: 'configured' });
  else out.push({ path: path.join(root, '.turbo', 'cache'), kind: 'default' });
  out.push({ path: path.join(root, 'node_modules', '.cache', 'turbo'), kind: 'legacy' });
  return out;
}

export interface DirStats {
  exists: boolean;
  bytes: number;
  files: number;
  /** Cache artifacts (one per task hash). */
  entries: number;
  newest?: number;
}

const ARTIFACT = /\.tar(?:\.zst|\.gz)?$/;
const STAT_BATCH = 64;

/** Recursively compute size + artifact count. Iterative and async so large caches don't block. */
export async function dirStats(dir: string, signal?: AbortSignal): Promise<DirStats> {
  const stats: DirStats = { exists: false, bytes: 0, files: 0, entries: 0 };
  try {
    const st = await fs.promises.stat(dir);
    if (!st.isDirectory()) return stats;
  } catch {
    return stats;
  }
  stats.exists = true;
  const stack = [dir];
  while (stack.length) {
    if (signal?.aborted) break;
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    // Bounded concurrency: a flat cache dir can hold tens of thousands of files, and stat'ing
    // them all at once floods the libuv threadpool other extension-host I/O depends on.
    for (let i = 0; i < entries.length && !signal?.aborted; i += STAT_BATCH) {
      await Promise.all(
        entries.slice(i, i + STAT_BATCH).map(async (e) => {
          const p = path.join(cur, e.name);
          if (e.isDirectory()) {
            stack.push(p);
            return;
          }
          try {
            const st = await fs.promises.stat(p);
            stats.bytes += st.size;
            stats.files++;
            if (ARTIFACT.test(e.name)) {
              stats.entries++;
              if (!stats.newest || st.mtimeMs > stats.newest) stats.newest = st.mtimeMs;
            }
          } catch {
            /* file vanished */
          }
        }),
      );
    }
  }
  return stats;
}

/** Delete the contents of a cache dir (keeps the directory itself). */
export async function clearDir(dir: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.promises.readdir(dir);
  } catch {
    return;
  }
  await Promise.all(entries.map((e) => fs.promises.rm(path.join(dir, e), { recursive: true, force: true, maxRetries: 3 })));
}

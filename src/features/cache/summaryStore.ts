// Loads + caches run summaries from <root>/.turbo/runs (pure Node).
import fs from 'node:fs';
import path from 'node:path';
import { parseRunSummary, RawRunSummary, RunSummaryView, toView } from './summary';

export interface LoadedSummary {
  path: string;
  mtimeMs: number;
  raw: RawRunSummary;
  view: RunSummaryView;
}

export function runsDir(root: string): string {
  return path.join(root, '.turbo', 'runs');
}

/**
 * Parsed summaries kept in memory. Each one carries every task's input-file hashes, so in a big
 * monorepo a single entry can be tens of MB; keep an LRU instead of everything ever listed.
 */
const MAX_CACHED = 30;

export class SummaryStore {
  private cache = new Map<string, LoadedSummary>();

  /** Load one summary (cached by mtime). Throws on unreadable / invalid files. */
  async load(file: string): Promise<LoadedSummary> {
    const st = await fs.promises.stat(file);
    const hit = this.cache.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs) {
      // Refresh LRU position (Map keeps insertion order).
      this.cache.delete(file);
      this.cache.set(file, hit);
      return hit;
    }
    const raw = parseRunSummary(await fs.promises.readFile(file, 'utf8'));
    const loaded = { path: file, mtimeMs: st.mtimeMs, raw, view: toView(raw, file) };
    this.cache.delete(file);
    this.cache.set(file, loaded);
    while (this.cache.size > MAX_CACHED) this.cache.delete(this.cache.keys().next().value!);
    return loaded;
  }

  /** Newest-first list of summaries for a repo (at most `limit`), plus count of all files. */
  async list(root: string, limit = 30): Promise<{ summaries: LoadedSummary[]; total: number; errors: string[] }> {
    const dir = runsDir(root);
    let names: string[];
    try {
      names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith('.json'));
    } catch {
      return { summaries: [], total: 0, errors: [] };
    }
    const withTime = await Promise.all(
      names.map(async (n) => {
        const p = path.join(dir, n);
        try {
          return { p, t: (await fs.promises.stat(p)).mtimeMs };
        } catch {
          return undefined;
        }
      }),
    );
    const files = withTime.filter((x): x is { p: string; t: number } => !!x).sort((a, b) => b.t - a.t);
    const errors: string[] = [];
    const summaries: LoadedSummary[] = [];
    for (const f of files.slice(0, limit)) {
      try {
        summaries.push(await this.load(f.p));
      } catch (e) {
        errors.push(`${path.basename(f.p)}: ${e instanceof Error ? e.message : e}`);
      }
    }
    // Drop stale cache entries
    const live = new Set(files.map((f) => f.p));
    for (const k of this.cache.keys()) if (k.startsWith(dir) && !live.has(k)) this.cache.delete(k);
    summaries.sort((a, b) => (b.view.startTime ?? b.mtimeMs) - (a.view.startTime ?? a.mtimeMs));
    return { summaries, total: files.length, errors };
  }

  /** Most recent older summary (relative to `current`) that ran at least one of the same tasks. */
  async previousFor(current: LoadedSummary, root: string, listed?: LoadedSummary[]): Promise<LoadedSummary | undefined> {
    const summaries = listed ?? (await this.list(root, MAX_CACHED)).summaries;
    const ids = new Set(current.view.tasks.map((t) => t.taskId));
    const start = current.view.startTime ?? current.mtimeMs;
    return summaries.find((s) => s.path !== current.path && (s.view.startTime ?? s.mtimeMs) < start && s.view.tasks.some((t) => ids.has(t.taskId)));
  }
}

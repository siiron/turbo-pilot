// Pure graph algorithms used by the graph webview (focus, trace path, visibility).
import { ROOT_PACKAGE } from '../../core/types';

export interface GraphLike {
  /** node -> nodes it depends on */
  deps: Map<string, string[]>;
  /** node -> nodes that depend on it */
  dependents: Map<string, string[]>;
}

export function makeGraph(nodes: Array<{ name: string; dependencies: string[] }>): GraphLike {
  const deps = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  const names = new Set(nodes.map((n) => n.name));
  for (const n of nodes) {
    deps.set(n.name, []);
    dependents.set(n.name, []);
  }
  for (const n of nodes) {
    for (const d of n.dependencies) {
      if (!names.has(d) || d === n.name) continue;
      deps.get(n.name)!.push(d);
      dependents.get(d)!.push(n.name);
    }
  }
  return { deps, dependents };
}

/**
 * Breadth-first walk from `start` along `adj`. Returns reachable nodes with their distance.
 * `maxDepth` <= 0 means unlimited. The start node itself is not included.
 */
export function reachable(start: string, adj: Map<string, string[]>, maxDepth = 0): Map<string, number> {
  const seen = new Map<string, number>();
  let frontier = [start];
  let depth = 0;
  while (frontier.length && (maxDepth <= 0 || depth < maxDepth)) {
    depth++;
    const next: string[] = [];
    for (const n of frontier) {
      for (const m of adj.get(n) ?? []) {
        if (m === start || seen.has(m)) continue;
        seen.set(m, depth);
        next.push(m);
      }
    }
    frontier = next;
  }
  return seen;
}

export interface FocusOptions {
  depth: number;
  includeDependencies: boolean;
  includeDependents: boolean;
}

export function focusSet(g: GraphLike, name: string, opts: FocusOptions): Set<string> {
  const out = new Set<string>([name]);
  if (opts.includeDependencies) reachable(name, g.deps, opts.depth).forEach((_, k) => out.add(k));
  if (opts.includeDependents) reachable(name, g.dependents, opts.depth).forEach((_, k) => out.add(k));
  return out;
}

/** Shortest dependency path from `from` to `to` (following "depends on" edges), or undefined. */
export function shortestPath(adj: Map<string, string[]>, from: string, to: string): string[] | undefined {
  if (from === to) return [from];
  const prev = new Map<string, string>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const n = queue.shift()!;
    for (const m of adj.get(n) ?? []) {
      if (seen.has(m)) continue;
      seen.add(m);
      prev.set(m, n);
      if (m === to) {
        const path = [to];
        let cur = to;
        while (cur !== from) {
          cur = prev.get(cur)!;
          path.unshift(cur);
        }
        return path;
      }
      queue.push(m);
    }
  }
  return undefined;
}

/** All simple dependency paths from `from` to `to` (capped at `limit`). */
export function allPaths(adj: Map<string, string[]>, from: string, to: string, limit = 200): string[][] {
  const result: string[][] = [];
  // Prune: only walk nodes that can reach `to`.
  const reverse = new Map<string, string[]>();
  adj.forEach((targets, src) =>
    targets.forEach((t) => {
      const list = reverse.get(t);
      if (list) list.push(src);
      else reverse.set(t, [src]);
    }),
  );
  const canReach = new Set<string>([to, ...reachable(to, reverse).keys()]);
  if (!canReach.has(from)) return result;
  const path: string[] = [from];
  const onPath = new Set([from]);
  const walk = (n: string) => {
    if (result.length >= limit) return;
    if (n === to) {
      result.push([...path]);
      return;
    }
    for (const m of adj.get(n) ?? []) {
      if (onPath.has(m) || !canReach.has(m)) continue;
      path.push(m);
      onPath.add(m);
      walk(m);
      path.pop();
      onPath.delete(m);
    }
  };
  walk(from);
  return result;
}

export interface TraceResult {
  paths: string[][];
  /** True when the path was found from `to` to `from` (reverse direction). */
  reversed: boolean;
}

/** Trace dependency path(s) between two nodes, trying both directions. */
export function tracePaths(g: GraphLike, from: string, to: string, all: boolean): TraceResult {
  const find = (a: string, b: string) => {
    if (all) return allPaths(g.deps, a, b);
    const p = shortestPath(g.deps, a, b);
    return p ? [p] : [];
  };
  const forward = find(from, to);
  if (forward.length) return { paths: forward, reversed: false };
  return { paths: find(to, from), reversed: true };
}

export const edgeId = (source: string, target: string) => `${source}->${target}`;

export interface VisibilityState {
  hidden: string[];
  showRoot: boolean;
  focus?: { name: string } & FocusOptions;
  trace?: { from: string; to: string; all: boolean };
}

export interface VisibilityResult {
  nodes: Set<string>;
  /** Node/edge ids on traced paths (empty when no trace). */
  pathNodes: Set<string>;
  pathEdges: Set<string>;
  trace?: TraceResult;
}

/**
 * Decide which packages are drawn. Without focus/trace: everything except the hidden set (and
 * the root unless `showRoot`). Focus and trace replace the manual selection (like the Nx graph).
 */
export function computeVisibility(nodes: Array<{ name: string; dependencies: string[] }>, state: VisibilityState): VisibilityResult {
  const g = makeGraph(nodes);
  const hidden = new Set(state.hidden);
  const rootOk = (n: string) => state.showRoot || n !== ROOT_PACKAGE;
  let visible = new Set(nodes.map((n) => n.name).filter((n) => !hidden.has(n) && rootOk(n)));
  if (state.focus && g.deps.has(state.focus.name)) {
    const f = focusSet(g, state.focus.name, state.focus);
    visible = new Set([...f].filter((n) => rootOk(n) || n === state.focus!.name));
  }
  const pathNodes = new Set<string>();
  const pathEdges = new Set<string>();
  let trace: TraceResult | undefined;
  if (state.trace && g.deps.has(state.trace.from) && g.deps.has(state.trace.to)) {
    trace = tracePaths(g, state.trace.from, state.trace.to, state.trace.all);
    for (const p of trace.paths) {
      p.forEach((n, i) => {
        pathNodes.add(n);
        if (i > 0) pathEdges.add(edgeId(p[i - 1], n));
      });
    }
    if (trace.paths.length) visible = new Set(pathNodes);
    else {
      visible.add(state.trace.from);
      visible.add(state.trace.to);
    }
  }
  return { nodes: visible, pathNodes, pathEdges, trace };
}

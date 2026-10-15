// Pure conversion of graph models into cytoscape element definitions (no DOM, no vscode).
import { edgeId, VisibilityResult } from './algorithms';
import type { PackageGraphModel, TaskGraphModel } from './model';

export interface ElementDef {
  group: 'nodes' | 'edges';
  data: Record<string, unknown> & { id: string };
  classes?: string;
}

export type Measure = (label: string, bold?: boolean) => number;

const NODE_PAD = 28;
const MIN_W = 60;

export const folderNodeId = (folder: string) => `folder:${folder}`;
export const packageGroupId = (pkg: string) => `pkg:${pkg}`;

export interface PackageElementOptions {
  groupByFolder: boolean;
  affected?: ReadonlySet<string>;
  focus?: string;
  measure: Measure;
}

export function buildPackageElements(model: PackageGraphModel, vis: VisibilityResult, opts: PackageElementOptions): ElementDef[] {
  const out: ElementDef[] = [];
  const visible = model.packages.filter((p) => vis.nodes.has(p.name));
  if (opts.groupByFolder) {
    const folders = new Set(visible.map((p) => p.folder).filter(Boolean));
    for (const f of [...folders].sort()) {
      out.push({ group: 'nodes', data: { id: folderNodeId(f), label: f + '/', kind: 'folder' }, classes: 'folder' });
    }
  }
  for (const p of visible) {
    const classes: string[] = [p.kind];
    if (opts.affected?.has(p.name)) classes.push('affected');
    if (opts.focus === p.name) classes.push('focused');
    if (vis.pathNodes.has(p.name)) classes.push('path');
    const label = p.name;
    out.push({
      group: 'nodes',
      data: {
        id: p.name,
        label,
        kind: p.kind,
        w: Math.max(MIN_W, Math.ceil(opts.measure(label)) + NODE_PAD),
        parent: opts.groupByFolder && p.folder ? folderNodeId(p.folder) : undefined,
      },
      classes: classes.join(' '),
    });
  }
  for (const p of visible) {
    for (const d of p.dependencies) {
      if (!vis.nodes.has(d)) continue;
      const id = edgeId(p.name, d);
      out.push({ group: 'edges', data: { id, source: p.name, target: d }, classes: vis.pathEdges.has(id) ? 'path' : undefined });
    }
  }
  return out;
}

export interface TaskElementOptions {
  groupByPackage: boolean;
  measure: Measure;
}

export function taskStatusClass(t: { cacheDisabled: boolean; cacheStatus: string }): string {
  if (t.cacheDisabled) return 'nocache';
  return t.cacheStatus === 'HIT' ? 'hit' : 'miss';
}

export function buildTaskElements(model: TaskGraphModel, opts: TaskElementOptions): ElementDef[] {
  const out: ElementDef[] = [];
  if (opts.groupByPackage) {
    for (const pkg of [...new Set(model.tasks.map((t) => t.package))].sort()) {
      out.push({ group: 'nodes', data: { id: packageGroupId(pkg), label: pkg, kind: 'folder' }, classes: 'folder' });
    }
  }
  for (const t of model.tasks) {
    const classes = ['task', taskStatusClass(t)];
    if (t.persistent) classes.push('persistent');
    if (!t.command) classes.push('noscript');
    const title = t.persistent ? `${t.task} ∞` : t.task;
    const label = opts.groupByPackage ? title : `${title}\n${t.package}`;
    const w = Math.max(opts.measure(title, true), opts.groupByPackage ? 0 : opts.measure(t.package));
    out.push({
      group: 'nodes',
      data: {
        id: t.id,
        label,
        kind: 'task',
        w: Math.max(MIN_W, Math.ceil(w) + NODE_PAD),
        h: opts.groupByPackage ? 32 : 44,
        parent: opts.groupByPackage ? packageGroupId(t.package) : undefined,
      },
      classes: classes.join(' '),
    });
  }
  for (const t of model.tasks) {
    for (const d of t.dependencies) out.push({ group: 'edges', data: { id: edgeId(t.id, d), source: t.id, target: d } });
  }
  return out;
}

/** Stable key describing the graph structure; layout is only re-run when it changes. */
export function structureKey(elements: ElementDef[], extra: string): string {
  return extra + '|' + elements.map((e) => `${e.data.id}<${(e.data.parent as string) ?? ''}`).join(',');
}

// Pure decision & argument helpers for taskRunner commands (no vscode import; unit tested).
import path from 'node:path';
import { ROOT_PACKAGE, type TurboPackage } from '../../core/types';
import { emptyFilter, type RunOptions } from './runArgs';

export type Verb = 'run' | 'watch';
export type FlowTarget = 'all' | 'pick' | 'affected' | 'options';

/**
 * If `folderFsPath` is a parent folder grouping one or more workspace packages (e.g. `apps/`)
 * rather than a package directory itself, return its POSIX relative path and contained count.
 */
export function packageGroupForFolder(
  root: string,
  folderFsPath: string,
  packages: readonly Pick<TurboPackage, 'isRoot' | 'relativePath'>[],
): { rel: string; count: number } | undefined {
  const rel = path.relative(root, folderFsPath).split(path.sep).join('/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  const inside = packages.filter((p) => !p.isRoot && `${p.relativePath}/`.startsWith(`${rel}/`));
  if (!inside.length || inside.some((p) => p.relativePath === rel)) return undefined;
  return { rel, count: inside.length };
}

/** Args + label for running/watching a task in every package under a grouping folder. */
export function folderRunSpec(verb: Verb, taskName: string, relFolder: string): { args: string[]; label: string } {
  const prefix = verb === 'watch' ? 'watch ' : '';
  return {
    args: [verb, taskName, `--filter=./${relFolder}/**`],
    label: `${prefix}${taskName} (${relFolder}/)`,
  };
}

/** Args + label for executing a task against a target chosen in the Run/Watch flow. */
export function targetRunSpec(
  verb: Verb,
  taskName: string,
  target: Exclude<FlowTarget, 'options'>,
  pickedPackages: readonly string[] = [],
): { args: string[]; label: string } {
  const prefix = verb === 'watch' ? 'watch ' : '';
  if (target === 'all') return { args: [verb, taskName], label: `${prefix}${taskName}` };
  if (target === 'affected') return { args: [verb, taskName, '--affected'], label: `${prefix}${taskName} (affected)` };
  return {
    args: [verb, taskName, ...pickedPackages.map((p) => `--filter=${p}`)],
    label: `${prefix}${taskName} (${pickedPackages.join(', ')})`,
  };
}

/** `turbo watch` args for a single package task. */
export function watchPackageTaskArgs(pkg: Pick<TurboPackage, 'name' | 'isRoot'>, taskName: string): string[] {
  return pkg.isRoot ? ['watch', `${ROOT_PACKAGE}#${taskName}`] : ['watch', taskName, `--filter=${pkg.name}`];
}

/** Extract the task name from `"task"` or `"pkg#task"`. */
export function taskNameFromString(arg: string): string {
  return arg.includes('#') ? arg.slice(arg.lastIndexOf('#') + 1) : arg;
}

/** Prefill RunOptions for a specific package + task. */
export function prefillForPackageTask(pkg: Pick<TurboPackage, 'name' | 'isRoot'>, taskName: string): Partial<RunOptions> {
  if (pkg.isRoot) return { tasks: [`${ROOT_PACKAGE}#${taskName}`], scope: 'all' };
  return { tasks: [taskName], scope: 'filter', filter: { ...emptyFilter(), packages: [pkg.name] } };
}

/** Prefill RunOptions from a `"task"` or `"pkg#task"` string argument. */
export function prefillFromTaskString(arg: string): Partial<RunOptions> {
  if (!arg.includes('#')) return { tasks: [arg], scope: 'all' };
  const idx = arg.lastIndexOf('#');
  const pkgName = arg.slice(0, idx);
  if (pkgName === ROOT_PACKAGE) return { tasks: [arg], scope: 'all' };
  return { tasks: [arg.slice(idx + 1)], scope: 'filter', filter: { ...emptyFilter(), packages: [pkgName] } };
}

/** Non-root packages sorted with those defining `task` in `package.json` scripts first. */
export function sortPackagesForTask<T extends Pick<TurboPackage, 'isRoot' | 'scripts'>>(packages: readonly T[], task: string): T[] {
  return packages.filter((p) => !p.isRoot).sort((a, b) => Number(!a.scripts[task]) - Number(!b.scripts[task]));
}

/** Extract a run record ID from a tree node, object with `id`, or raw string. */
export function recordIdFromArg(arg: unknown): string | undefined {
  if (typeof arg === 'string') return arg || undefined;
  if (!arg || typeof arg !== 'object') return undefined;
  const obj = arg as { kind?: unknown; rec?: { id?: unknown }; id?: unknown };
  if (obj.kind === 'run' && typeof obj.rec?.id === 'string') return obj.rec.id;
  return typeof obj.id === 'string' ? obj.id : undefined;
}

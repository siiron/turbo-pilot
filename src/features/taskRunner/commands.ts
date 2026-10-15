import * as vscode from 'vscode';
import path from 'node:path';
import { packageFromArg, pickPackage, TaskNode, taskFromArg } from '../../core/args';
import type { TurboConsole } from '../../core/context';
import type { RunRecord } from '../../core/taskRunService';
import { PackageTask, ROOT_PACKAGE, TurboPackage, TurboWorkspace } from '../../core/types';
import { getPackageTasks } from '../../core/workspaceLoader';
import { findScriptKey, findTurboTaskKey, KeyLocation } from './jsonLocator';
import type { PackagesTreeProvider } from './packagesTree';
import { openRunOptions } from './runOptionsPanel';
import { emptyFilter, RunOptions } from './runArgs';
import { affectedEnv, displayInvocation, invocationFor, runPackageTask, runTurboTasks, withDefaultsBeforePassThrough } from './runner';
import type { RunNode } from './runsTree';

type Verb = 'run' | 'watch';

export function registerCommands(tc: TurboConsole, packagesTree: PackagesTreeProvider): vscode.Disposable[] {
  const cmd = (id: string, fn: (...args: any[]) => unknown) =>
    vscode.commands.registerCommand(id, async (...args: any[]) => {
      try {
        await fn(...args);
      } catch (e) {
        tc.log.error(e);
        void vscode.window.showErrorMessage(`Turbo Console: ${e instanceof Error ? e.message : String(e)}`);
      }
    });

  return [
    cmd('turboConsole.runTask', (arg?: unknown) => runTaskFlow(tc, 'run', arg)),
    cmd('turboConsole.watchTask', (arg?: unknown) => runTaskFlow(tc, 'watch', arg)),
    cmd('turboConsole.runTaskWithOptions', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (ws) await openRunOptions(tc, ws, prefillFromArg(ws, arg));
    }),
    cmd('turboConsole.runAffected', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const names = typeof arg === 'string' || isTaskNode(arg) ? [taskNameOf(arg)!] : await pickTaskNames(ws, { many: true, title: 'Run affected — select task(s)' });
      if (!names?.length) return;
      const env = affectedEnv();
      await runTurboTasks(tc, ws, ['run', ...names, '--affected'], `${names.join(' ')} (affected)`, env);
      if (!env) tc.log.info('Affected run uses turbo\'s default base (main). Set "turboConsole.affectedBase" to change it.');
    }),
    cmd('turboConsole.runPackageTask', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (ws && resolved) await runPackageTask(tc, ws, resolved.pkg, resolved.task);
    }),
    cmd('turboConsole.runPackageTaskWithOptions', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!ws || !resolved) return;
      const { pkg, task } = resolved;
      if (!task.inTurboJson) {
        const choice = await vscode.window.showWarningMessage(
          `"${task.taskName}" is not defined in turbo.json, so turbo run options don't apply. It can only run as a plain ${ws.packageManager} script.`,
          'Run Script',
          'Open Run Options Anyway',
        );
        if (choice === 'Run Script') await runPackageTask(tc, ws, pkg, task);
        if (choice !== 'Open Run Options Anyway') return;
      }
      await openRunOptions(tc, ws, prefillForTask(pkg, task));
    }),
    cmd('turboConsole.runTaskInAllPackages', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const name = taskNameOf(arg) ?? (await pickTaskNames(ws, { title: 'Run in all packages' }))?.[0];
      if (name) await runTurboTasks(tc, ws, ['run', name], name);
    }),
    cmd('turboConsole.runPackageWithDependents', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!ws || !resolved) return;
      if (!resolved.task.inTurboJson) {
        void vscode.window.showWarningMessage(`"${resolved.task.taskName}" is not defined in turbo.json; turbo can't include dependents. Add it to turbo.json "tasks" first.`);
        return;
      }
      await runPackageTask(tc, ws, resolved.pkg, resolved.task, { dependents: !resolved.pkg.isRoot });
    }),
    cmd('turboConsole.copyTaskId', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!resolved) return;
      await vscode.env.clipboard.writeText(resolved.task.taskId);
      void vscode.window.setStatusBarMessage(`$(copy) Copied ${resolved.task.taskId}`, 2500);
    }),
    cmd('turboConsole.copyRunCommand', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!ws || !resolved) return;
      const inv = invocationFor(ws, resolved.pkg, resolved.task);
      const text = inv.kind === 'turbo' ? displayInvocation(tc, ws, { kind: 'turbo', args: withDefaultsBeforePassThrough(tc, inv.args) }) : displayInvocation(tc, ws, inv);
      await vscode.env.clipboard.writeText(text);
      void vscode.window.setStatusBarMessage(`$(copy) Copied: ${text}`, 3000);
    }),
    cmd('turboConsole.openPackageJson', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const pkg = packageFromArg(ws, arg) ?? (await pickPackage(ws, { includeRoot: true, placeHolder: 'Open package.json of…' }));
      if (pkg) await vscode.window.showTextDocument(vscode.Uri.file(pkg.packageJsonPath));
    }),
    cmd('turboConsole.revealInExplorer', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const pkg = packageFromArg(ws, arg) ?? (await pickPackage(ws, { includeRoot: true }));
      if (pkg) await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(pkg.absPath));
    }),
    cmd('turboConsole.goToTaskDefinition', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (ws && resolved) await goToTaskDefinition(ws, resolved.pkg, resolved.task);
    }),
    cmd('turboConsole.togglePackagesViewMode', async () => {
      const cfg = vscode.workspace.getConfiguration('turboConsole');
      const next = packagesTree.viewMode === 'tree' ? 'list' : 'tree';
      const insp = cfg.inspect<string>('packagesViewMode');
      const target = insp?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await cfg.update('packagesViewMode', next, target);
    }),

    // Running & Recent Tasks
    cmd('turboConsole.rerunTask', async (arg?: unknown) => {
      const rec = recordFromArg(tc, arg) ?? (await pickRecord(tc, 'all'));
      if (rec) await rerun(tc, rec);
    }),
    cmd('turboConsole.stopTask', async (arg?: unknown) => {
      const rec = recordFromArg(tc, arg) ?? (await pickRecord(tc, 'running'));
      if (rec) tc.runs.stop(rec.id);
    }),
    cmd('turboConsole.showTaskTerminal', async (arg?: unknown) => {
      const rec = recordFromArg(tc, arg) ?? (await pickRecord(tc, 'running'));
      if (!rec) return;
      const term = vscode.window.terminals.find((t) => t.name.includes(rec.label));
      if (term) term.show();
      else void vscode.window.showInformationMessage(`The terminal for "${rec.label}" is no longer open.`);
    }),
    cmd('turboConsole.clearRecentTasks', () => tc.runs.clearFinished()),
  ];
}

// ---------------------------------------------------------------------------------------------
// Run Task flow (NX Console-like: task → target → run)
// ---------------------------------------------------------------------------------------------

async function runTaskFlow(tc: TurboConsole, verb: Verb, arg: unknown) {
  const ws = await tc.workspace.require();
  if (!ws) return;

  // Explorer context menu on a folder that groups packages (e.g. apps/): run a task in all of them.
  if (arg instanceof vscode.Uri) {
    const rel = path.relative(ws.root, arg.fsPath).split(path.sep).join('/');
    const inside = rel && !rel.startsWith('..') ? ws.packages.filter((p) => !p.isRoot && (p.relativePath + '/').startsWith(rel + '/')) : [];
    const exact = inside.find((p) => p.relativePath === rel);
    if (inside.length && !exact) {
      const name = (await pickTaskNames(ws, { title: `${verb === 'watch' ? 'Watch' : 'Run'} a task in ${rel}/ (${inside.length} packages)` }))?.[0];
      if (name) await runTurboTasks(tc, ws, [verb, name, `--filter=./${rel}/**`], `${verb === 'watch' ? 'watch ' : ''}${name} (${rel}/)`);
      return;
    }
  }

  // Explorer context menu inside a package / Packages view package: run one of that package's tasks.
  if (arg instanceof vscode.Uri || (arg as any)?.kind === 'package') {
    const pkg = packageFromArg(ws, arg);
    if (pkg) {
      const task = await pickPackageTask(ws, pkg);
      if (!task) return;
      if (verb === 'watch') return watchPackageTask(tc, ws, pkg, task);
      return runPackageTask(tc, ws, pkg, task);
    }
  }
  const resolved = taskFromArg(ws, arg);
  if (resolved) {
    if (verb === 'watch') return watchPackageTask(tc, ws, resolved.pkg, resolved.task);
    return runPackageTask(tc, ws, resolved.pkg, resolved.task);
  }

  const name = (typeof arg === 'string' && arg) || (await pickTaskNames(ws, { title: verb === 'watch' ? 'Watch Task' : 'Run Task', step: 1 }))?.[0];
  if (!name) return;

  const withScript = ws.packages.filter((p) => !p.isRoot && name in p.scripts);
  type Target = vscode.QuickPickItem & { value: 'all' | 'pick' | 'affected' | 'options' };
  const items: Target[] = [
    { label: '$(globe) All packages', description: `turbo ${verb} ${name}`, detail: `${withScript.length} package${withScript.length === 1 ? '' : 's'} define a "${name}" script`, value: 'all' },
    { label: '$(package) Select packages…', description: '--filter', detail: 'Pick one or more packages (dependencies run first, as configured in turbo.json)', value: 'pick' },
    { label: '$(git-compare) Affected packages', description: '--affected', detail: `Packages changed since ${vscode.workspace.getConfiguration('turboConsole').get('affectedBase') || 'main'} and their dependents`, value: 'affected' },
    { label: '$(settings-gear) Configure flags & filters…', description: 'Run Options UI', detail: 'Open the form with every turbo flag, filters, dry run and command preview', value: 'options' },
  ];
  const target = await quickPick(items, { title: `${verb === 'watch' ? 'Watch' : 'Run'} "${name}" — target`, step: 2, totalSteps: 2, placeHolder: 'Where should the task run?' });
  if (!target) return;

  const env = target.value === 'affected' ? affectedEnv() : undefined;
  switch (target.value) {
    case 'all':
      return runTurboTasks(tc, ws, [verb, name], verb === 'watch' ? `watch ${name}` : name);
    case 'affected':
      return runTurboTasks(tc, ws, [verb, name, '--affected'], `${verb === 'watch' ? 'watch ' : ''}${name} (affected)`, env);
    case 'options':
      return openRunOptions(tc, ws, { tasks: [name], watch: verb === 'watch' });
    case 'pick': {
      const pkgs = await pickPackages(ws, name);
      if (!pkgs?.length) return;
      const filters = pkgs.map((p) => `--filter=${p}`);
      const label = `${verb === 'watch' ? 'watch ' : ''}${name} (${pkgs.join(', ')})`;
      return runTurboTasks(tc, ws, [verb, name, ...filters], label);
    }
  }
}

async function watchPackageTask(tc: TurboConsole, ws: TurboWorkspace, pkg: TurboPackage, task: PackageTask) {
  if (!task.inTurboJson) {
    void vscode.window.showWarningMessage(`"${task.taskName}" is not defined in turbo.json, so it can't be run with turbo watch.`);
    return;
  }
  const args = pkg.isRoot ? ['watch', `${ROOT_PACKAGE}#${task.taskName}`] : ['watch', task.taskName, `--filter=${pkg.name}`];
  return runTurboTasks(tc, ws, args, `watch ${task.taskId}`);
}

function quickPick<T extends vscode.QuickPickItem>(items: T[], opts: { title: string; placeHolder?: string; step?: number; totalSteps?: number }): Promise<T | undefined> {
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick<T>();
    qp.items = items;
    qp.title = opts.title;
    qp.placeholder = opts.placeHolder;
    qp.step = opts.step;
    qp.totalSteps = opts.totalSteps;
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    let done = false;
    qp.onDidAccept(() => {
      done = true;
      resolve(qp.selectedItems[0]);
      qp.hide();
    });
    qp.onDidHide(() => {
      if (!done) resolve(undefined);
      qp.dispose();
    });
    qp.show();
  });
}

/** Quick pick of turbo.json task names (with how many packages implement each). */
async function pickTaskNames(ws: TurboWorkspace, opts: { many?: boolean; title: string; step?: number }): Promise<string[] | undefined> {
  if (!ws.taskNames.length) {
    const open = await vscode.window.showWarningMessage('No tasks are defined in turbo.json.', 'Open turbo.json');
    if (open) await vscode.window.showTextDocument(vscode.Uri.file(ws.turboJsonPath));
    return undefined;
  }
  const defs = ws.turboJson.tasks ?? ws.turboJson.pipeline ?? {};
  const items = ws.taskNames.map((name) => {
    const count = ws.packages.filter((p) => !p.isRoot && name in p.scripts).length;
    const def = defs[name];
    const flags = [def?.persistent ? 'persistent' : '', def?.cache === false ? 'no cache' : ''].filter(Boolean).join(', ');
    return {
      label: `$(${def?.persistent ? 'server-process' : 'tools'}) ${name}`,
      name,
      description: `${count} package${count === 1 ? '' : 's'}${flags ? ` · ${flags}` : ''}`,
      detail: def?.dependsOn?.length ? `dependsOn: ${def.dependsOn.join(', ')}` : undefined,
    };
  });
  if (opts.many) {
    const picks = await vscode.window.showQuickPick(items, { canPickMany: true, title: opts.title, placeHolder: 'Select one or more tasks' });
    return picks?.map((p) => p.name);
  }
  const pick = await quickPick(items, { title: opts.title, placeHolder: 'Select a task from turbo.json', step: opts.step, totalSteps: opts.step ? 2 : undefined });
  return pick ? [pick.name] : undefined;
}

async function pickPackages(ws: TurboWorkspace, task: string): Promise<string[] | undefined> {
  const items = ws.packages
    .filter((p) => !p.isRoot)
    .map((p) => ({
      label: `$(package) ${p.name}`,
      name: p.name,
      description: p.relativePath,
      detail: p.scripts[task] ? p.scripts[task] : `no "${task}" script (dependencies may still run)`,
    }))
    .sort((a, b) => Number(!ws.packages.find((p) => p.name === a.name)!.scripts[task]) - Number(!ws.packages.find((p) => p.name === b.name)!.scripts[task]));
  const picks = await vscode.window.showQuickPick(items, { canPickMany: true, title: `Run "${task}" — select packages`, placeHolder: 'Select one or more packages', matchOnDescription: true });
  return picks?.map((p) => p.name);
}

async function pickPackageTask(ws: TurboWorkspace, pkg: TurboPackage): Promise<PackageTask | undefined> {
  const tasks = getPackageTasks(ws, pkg);
  if (!tasks.length) {
    void vscode.window.showInformationMessage(`${pkg.name === ROOT_PACKAGE ? 'The workspace root' : pkg.name} has no scripts or turbo tasks.`);
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(
    tasks.map((t) => ({
      label: `$(${t.inTurboJson ? 'tools' : 'terminal'}) ${t.taskName}`,
      description: t.inTurboJson ? 'turbo' : 'script only',
      detail: t.command ?? 'no script in package.json',
      task: t,
    })),
    { title: `Run a task in ${pkg.isRoot ? 'the workspace root' : pkg.name}`, placeHolder: 'Select a task', matchOnDetail: true },
  );
  return pick?.task;
}

async function resolvePackageTask(ws: TurboWorkspace, arg: unknown): Promise<{ pkg: TurboPackage; task: PackageTask } | undefined> {
  const resolved = taskFromArg(ws, arg);
  if (resolved) return resolved;
  const pkg = packageFromArg(ws, arg) ?? (await pickPackage(ws, { includeRoot: true, placeHolder: 'Select a package' }));
  if (!pkg) return undefined;
  const task = await pickPackageTask(ws, pkg);
  return task ? { pkg, task } : undefined;
}

function isTaskNode(arg: unknown): arg is TaskNode {
  return (arg as any)?.kind === 'task' && !!(arg as any).task;
}

/** Task name from a TaskNode, "task" or "pkg#task" string. */
function taskNameOf(arg: unknown): string | undefined {
  if (isTaskNode(arg)) return arg.task.taskName;
  if (typeof arg === 'string' && arg) return arg.includes('#') ? arg.slice(arg.lastIndexOf('#') + 1) : arg;
  return undefined;
}

function prefillForTask(pkg: TurboPackage, task: PackageTask): Partial<RunOptions> {
  if (pkg.isRoot) return { tasks: [`${ROOT_PACKAGE}#${task.taskName}`], scope: 'all' };
  return { tasks: [task.taskName], scope: 'filter', filter: { ...emptyFilter(), packages: [pkg.name] } };
}

function prefillFromArg(ws: TurboWorkspace, arg: unknown): Partial<RunOptions> {
  const resolved = taskFromArg(ws, arg);
  if (resolved) return prefillForTask(resolved.pkg, resolved.task);
  if (typeof arg === 'string' && arg) {
    if (arg.includes('#')) {
      const idx = arg.lastIndexOf('#');
      const pkgName = arg.slice(0, idx);
      if (pkgName === ROOT_PACKAGE) return { tasks: [arg], scope: 'all' };
      return { tasks: [arg.slice(idx + 1)], scope: 'filter', filter: { ...emptyFilter(), packages: [pkgName] } };
    }
    return { tasks: [arg], scope: 'all' };
  }
  const pkg = arg ? packageFromArg(ws, arg) : undefined;
  if (pkg && !pkg.isRoot) return { scope: 'filter', filter: { ...emptyFilter(), packages: [pkg.name] } };
  return {};
}

// ---------------------------------------------------------------------------------------------
// Go to definition
// ---------------------------------------------------------------------------------------------

export async function goToTaskDefinition(ws: TurboWorkspace, pkg: TurboPackage, task: PackageTask) {
  const open = async (file: string, find: (text: string) => KeyLocation | undefined) => {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const loc = find(doc.getText());
    const editor = await vscode.window.showTextDocument(doc, { preview: true });
    if (loc) {
      const range = new vscode.Range(doc.positionAt(loc.offset), doc.positionAt(loc.offset + loc.length));
      editor.selection = new vscode.Selection(range.start, range.end);
      editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }
    return !!loc;
  };
  if (task.command !== undefined && (await open(pkg.packageJsonPath, (t) => findScriptKey(t, task.taskName)))) return;
  if (pkg.turboJsonPath && (await fileHasTaskKey(pkg.turboJsonPath, task.taskName))) {
    await open(pkg.turboJsonPath, (t) => findTurboTaskKey(t, task.taskName));
    return;
  }
  if (task.definitionKey) {
    await open(ws.turboJsonPath, (t) => findTurboTaskKey(t, task.definitionKey!));
    return;
  }
  await open(pkg.packageJsonPath, () => undefined);
}

async function fileHasTaskKey(file: string, key: string): Promise<boolean> {
  try {
    const text = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(file))).toString('utf8');
    return !!findTurboTaskKey(text, key);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------

function recordFromArg(tc: TurboConsole, arg: unknown): RunRecord | undefined {
  const a = arg as any;
  const id: string | undefined = a?.kind === 'run' ? (a as RunNode).rec.id : typeof a?.id === 'string' ? a.id : typeof a === 'string' ? a : undefined;
  return id ? tc.runs.all.find((r) => r.id === id) : undefined;
}

async function pickRecord(tc: TurboConsole, which: 'all' | 'running'): Promise<RunRecord | undefined> {
  const recs = which === 'running' ? tc.runs.running : [...tc.runs.all];
  if (!recs.length) {
    void vscode.window.showInformationMessage(which === 'running' ? 'No turbo tasks are running.' : 'No recent turbo tasks.');
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(
    recs.map((rec) => ({
      label: `$(${rec.status === 'running' ? 'loading~spin' : rec.status === 'succeeded' ? 'pass' : rec.status === 'failed' ? 'error' : 'circle-slash'}) ${rec.label}`,
      description: rec.status,
      rec,
    })),
    { placeHolder: 'Select a task run' },
  );
  return pick?.rec;
}

async function rerun(tc: TurboConsole, rec: RunRecord) {
  const ws = await tc.workspace.get();
  if (rec.turboArgs && ws) {
    const env = rec.turboArgs.includes('--affected') ? affectedEnv() : undefined;
    const runWs = { ...ws, root: rec.cwd };
    await tc.runs.runTurbo(runWs, withDefaultsBeforePassThrough(tc, rec.turboArgs), { label: rec.label, cwd: rec.cwd, env, raw: true });
    return;
  }
  await tc.runs.rerun(rec);
}


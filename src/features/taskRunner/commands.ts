import * as vscode from 'vscode';
import { packageFromArg, pickPackage, type TaskNode, taskFromArg } from '../../core/args';
import type { TurboPilot } from '../../core/context';
import type { RunRecord } from '../../core/taskRunService';
import { type PackageTask, ROOT_PACKAGE, type TurboPackage, type TurboWorkspace } from '../../core/types';
import { getPackageTasks } from '../../core/workspaceLoader';
import {
  type FlowTarget,
  folderRunSpec,
  packageGroupForFolder,
  prefillForPackageTask,
  prefillFromTaskString,
  recordIdFromArg,
  sortPackagesForTask,
  targetRunSpec,
  taskNameFromString,
  type Verb,
  watchPackageTaskArgs,
} from './commandLogic';
import { findScriptKey, findTurboTaskKey, type KeyLocation } from './jsonLocator';
import type { PackagesTreeProvider } from './packagesTree';
import { emptyFilter, type RunOptions } from './runArgs';
import { openRunOptions } from './runOptionsPanel';
import { affectedEnv, displayInvocation, invocationFor, runPackageTask, runTurboTasks, withDefaultsBeforePassThrough } from './runner';

export function registerCommands(tc: TurboPilot, packagesTree: PackagesTreeProvider): vscode.Disposable[] {
  const cmd = (id: string, fn: (...args: any[]) => unknown) =>
    vscode.commands.registerCommand(id, async (...args: any[]) => {
      try {
        await fn(...args);
      } catch (e) {
        tc.log.error(e);
        void vscode.window.showErrorMessage(`Turbo Pilot: ${e instanceof Error ? e.message : String(e)}`);
      }
    });

  return [
    cmd('turboPilot.runTask', (arg?: unknown) => runTaskFlow(tc, 'run', arg)),
    cmd('turboPilot.watchTask', (arg?: unknown) => runTaskFlow(tc, 'watch', arg)),
    cmd('turboPilot.runTaskWithOptions', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (ws) await openRunOptions(tc, ws, prefillFromArg(ws, arg));
    }),
    cmd('turboPilot.runAffected', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const names = typeof arg === 'string' || isTaskNode(arg) ? [taskNameOf(arg)!] : await pickTaskNames(ws, { many: true, title: 'Run affected — select task(s)' });
      if (!names?.length) return;
      const env = affectedEnv();
      await runTurboTasks(tc, ws, ['run', ...names, '--affected'], `${names.join(' ')} (affected)`, env);
      if (!env) tc.log.info('Affected run uses turbo\'s default base (main). Set "turboPilot.affectedBase" to change it.');
    }),
    cmd('turboPilot.runPackageTask', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (ws && resolved) await runPackageTask(tc, ws, resolved.pkg, resolved.task);
    }),
    cmd('turboPilot.runPackageTaskWithOptions', async (arg?: unknown) => {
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
    cmd('turboPilot.runTaskInAllPackages', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const name = taskNameOf(arg) ?? (await pickTaskNames(ws, { title: 'Run in all packages' }))?.[0];
      if (name) await runTurboTasks(tc, ws, ['run', name], name);
    }),
    cmd('turboPilot.runPackageWithDependents', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!ws || !resolved) return;
      if (!resolved.task.inTurboJson) {
        void vscode.window.showWarningMessage(`"${resolved.task.taskName}" is not defined in turbo.json; turbo can't include dependents. Add it to turbo.json "tasks" first.`);
        return;
      }
      await runPackageTask(tc, ws, resolved.pkg, resolved.task, { dependents: !resolved.pkg.isRoot });
    }),
    cmd('turboPilot.copyTaskId', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!resolved) return;
      await vscode.env.clipboard.writeText(resolved.task.taskId);
      void vscode.window.setStatusBarMessage(`$(copy) Copied ${resolved.task.taskId}`, 2500);
    }),
    cmd('turboPilot.copyRunCommand', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (!ws || !resolved) return;
      const inv = invocationFor(ws, resolved.pkg, resolved.task);
      const text = inv.kind === 'turbo' ? displayInvocation(tc, ws, { kind: 'turbo', args: withDefaultsBeforePassThrough(tc, inv.args) }) : displayInvocation(tc, ws, inv);
      await vscode.env.clipboard.writeText(text);
      void vscode.window.setStatusBarMessage(`$(copy) Copied: ${text}`, 3000);
    }),
    cmd('turboPilot.openPackageJson', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const pkg = packageFromArg(ws, arg) ?? (await pickPackage(ws, { includeRoot: true, placeHolder: 'Open package.json of…' }));
      if (pkg) await vscode.window.showTextDocument(vscode.Uri.file(pkg.packageJsonPath));
    }),
    cmd('turboPilot.revealInExplorer', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const pkg = packageFromArg(ws, arg) ?? (await pickPackage(ws, { includeRoot: true }));
      if (pkg) await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(pkg.absPath));
    }),
    cmd('turboPilot.goToTaskDefinition', async (arg?: unknown) => {
      const ws = await tc.workspace.require();
      const resolved = ws && (await resolvePackageTask(ws, arg));
      if (ws && resolved) await goToTaskDefinition(ws, resolved.pkg, resolved.task);
    }),
    cmd('turboPilot.togglePackagesViewMode', async () => {
      const cfg = vscode.workspace.getConfiguration('turboPilot');
      const next = packagesTree.viewMode === 'tree' ? 'list' : 'tree';
      const insp = cfg.inspect<string>('packagesViewMode');
      const target = insp?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await cfg.update('packagesViewMode', next, target);
    }),

    // Running & Recent Tasks
    cmd('turboPilot.rerunTask', async (arg?: unknown) => {
      const rec = recordFromArg(tc, arg) ?? (await pickRecord(tc, 'all'));
      if (rec) await rerun(tc, rec);
    }),
    cmd('turboPilot.stopTask', async (arg?: unknown) => {
      const rec = recordFromArg(tc, arg) ?? (await pickRecord(tc, 'running'));
      if (rec) tc.runs.stop(rec.id);
    }),
    cmd('turboPilot.showTaskTerminal', async (arg?: unknown) => {
      const rec = recordFromArg(tc, arg) ?? (await pickRecord(tc, 'running'));
      if (!rec) return;
      const term = vscode.window.terminals.find((t) => t.name.includes(rec.label));
      if (term) term.show();
      else void vscode.window.showInformationMessage(`The terminal for "${rec.label}" is no longer open.`);
    }),
    cmd('turboPilot.clearRecentTasks', () => tc.runs.clearFinished()),
  ];
}

// ---------------------------------------------------------------------------------------------
// Run Task flow (NX Console-like: task → target → run)
// ---------------------------------------------------------------------------------------------

interface FlowContext {
  tc: TurboPilot;
  ws: TurboWorkspace;
  verb: Verb;
}

function executePackageTask({ tc, ws, verb }: FlowContext, pkg: TurboPackage, task: PackageTask) {
  return verb === 'watch' ? watchPackageTask(tc, ws, pkg, task) : runPackageTask(tc, ws, pkg, task);
}

async function tryRunFolderGroup({ tc, ws, verb }: FlowContext, arg: unknown): Promise<boolean> {
  if (!(arg instanceof vscode.Uri)) return false;
  const group = packageGroupForFolder(ws.root, arg.fsPath, ws.packages);
  if (!group) return false;
  const title = `${verb === 'watch' ? 'Watch' : 'Run'} a task in ${group.rel}/ (${group.count} packages)`;
  const name = (await pickTaskNames(ws, { title }))?.[0];
  if (name) {
    const spec = folderRunSpec(verb, name, group.rel);
    await runTurboTasks(tc, ws, spec.args, spec.label);
  }
  return true;
}

async function tryRunDirectArg(ctx: FlowContext, arg: unknown): Promise<boolean> {
  const isPackageContext = arg instanceof vscode.Uri || (arg as { kind?: unknown } | undefined)?.kind === 'package';
  if (isPackageContext) {
    const pkg = packageFromArg(ctx.ws, arg);
    if (pkg) {
      const task = await pickPackageTask(ctx.ws, pkg);
      if (task) await executePackageTask(ctx, pkg, task);
      return true;
    }
  }
  const resolved = taskFromArg(ctx.ws, arg);
  if (!resolved) return false;
  await executePackageTask(ctx, resolved.pkg, resolved.task);
  return true;
}

async function pickFlowTarget(ws: TurboWorkspace, verb: Verb, name: string): Promise<FlowTarget | undefined> {
  const withScript = ws.packages.filter((p) => !p.isRoot && name in p.scripts).length;
  const base = vscode.workspace.getConfiguration('turboPilot').get('affectedBase') || 'main';
  type TargetItem = vscode.QuickPickItem & { value: FlowTarget };
  const items: TargetItem[] = [
    { label: '$(globe) All packages', description: `turbo ${verb} ${name}`, detail: `${withScript} package${withScript === 1 ? '' : 's'} define a "${name}" script`, value: 'all' },
    { label: '$(package) Select packages…', description: '--filter', detail: 'Pick one or more packages (dependencies run first, as configured in turbo.json)', value: 'pick' },
    { label: '$(git-compare) Affected packages', description: '--affected', detail: `Packages changed since ${base} and their dependents`, value: 'affected' },
    { label: '$(settings-gear) Configure flags & filters…', description: 'Run Options UI', detail: 'Open the form with every turbo flag, filters, dry run and command preview', value: 'options' },
  ];
  const pick = await quickPick(items, {
    title: `${verb === 'watch' ? 'Watch' : 'Run'} "${name}" — target`,
    step: 2,
    totalSteps: 2,
    placeHolder: 'Where should the task run?',
  });
  return pick?.value;
}

async function executeFlowTarget({ tc, ws, verb }: FlowContext, name: string, target: FlowTarget) {
  if (target === 'options') return openRunOptions(tc, ws, { tasks: [name], watch: verb === 'watch' });
  const picked = target === 'pick' ? await pickPackages(ws, name) : [];
  if (target === 'pick' && !picked?.length) return;
  const spec = targetRunSpec(verb, name, target, picked);
  const env = target === 'affected' ? affectedEnv() : undefined;
  return runTurboTasks(tc, ws, spec.args, spec.label, env);
}

async function runTaskFlow(tc: TurboPilot, verb: Verb, arg: unknown) {
  const ws = await tc.workspace.require();
  if (!ws) return;
  const ctx: FlowContext = { tc, ws, verb };
  if (await tryRunFolderGroup(ctx, arg)) return;
  if (await tryRunDirectArg(ctx, arg)) return;

  const title = verb === 'watch' ? 'Watch Task' : 'Run Task';
  const name = (typeof arg === 'string' && arg) || (await pickTaskNames(ws, { title, step: 1 }))?.[0];
  if (!name) return;

  const target = await pickFlowTarget(ws, verb, name);
  if (target) await executeFlowTarget(ctx, name, target);
}

async function watchPackageTask(tc: TurboPilot, ws: TurboWorkspace, pkg: TurboPackage, task: PackageTask) {
  if (!task.inTurboJson) {
    void vscode.window.showWarningMessage(`"${task.taskName}" is not defined in turbo.json, so it can't be run with turbo watch.`);
    return;
  }
  return runTurboTasks(tc, ws, watchPackageTaskArgs(pkg, task.taskName), `watch ${task.taskId}`);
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
  const items = sortPackagesForTask(ws.packages, task).map((p) => ({
    label: `$(package) ${p.name}`,
    name: p.name,
    description: p.relativePath,
    detail: p.scripts[task] ? p.scripts[task] : `no "${task}" script (dependencies may still run)`,
  }));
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
  return typeof arg === 'string' && arg ? taskNameFromString(arg) : undefined;
}

function prefillForTask(pkg: TurboPackage, task: PackageTask): Partial<RunOptions> {
  return prefillForPackageTask(pkg, task.taskName);
}

function prefillFromArg(ws: TurboWorkspace, arg: unknown): Partial<RunOptions> {
  const resolved = taskFromArg(ws, arg);
  if (resolved) return prefillForTask(resolved.pkg, resolved.task);
  if (typeof arg === 'string' && arg) return prefillFromTaskString(arg);
  const pkg = arg ? packageFromArg(ws, arg) : undefined;
  return pkg && !pkg.isRoot ? { scope: 'filter', filter: { ...emptyFilter(), packages: [pkg.name] } } : {};
}

// ---------------------------------------------------------------------------------------------
// Go to definition
// ---------------------------------------------------------------------------------------------

async function goToTaskDefinition(ws: TurboWorkspace, pkg: TurboPackage, task: PackageTask) {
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

function recordFromArg(tc: TurboPilot, arg: unknown): RunRecord | undefined {
  const id = recordIdFromArg(arg);
  return id ? tc.runs.all.find((r) => r.id === id) : undefined;
}

async function pickRecord(tc: TurboPilot, which: 'all' | 'running'): Promise<RunRecord | undefined> {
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

async function rerun(tc: TurboPilot, rec: RunRecord) {
  const ws = await tc.workspace.get();
  if (rec.turboArgs && ws) {
    const env = rec.turboArgs.includes('--affected') ? affectedEnv() : undefined;
    const runWs = { ...ws, root: rec.cwd };
    await tc.runs.runTurbo(runWs, withDefaultsBeforePassThrough(tc, rec.turboArgs), { label: rec.label, cwd: rec.cwd, env, raw: true });
    return;
  }
  await tc.runs.rerun(rec);
}


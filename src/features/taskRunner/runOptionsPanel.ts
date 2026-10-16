import * as vscode from 'vscode';
import path from 'node:path';
import { config, TurboPilot } from '../../core/context';
import type { DryRunJson } from '../../core/turboCli';
import { TurboWebviewPanel } from '../../core/webviewPanel';
import { TurboWorkspace } from '../../core/types';
import { buildRunArgs, compactFlags, defaultRunOptions, optionsKey, runEnv, runLabel, RunOptions } from './runArgs';
import { DryRunRow, HostToRunOptions, RunOptionsState, RunOptionsToHost } from './runOptionsProtocol';
import { displayTurboCommand, runTurboTasks, turboPrefix, withDefaultsBeforePassThrough } from './runner';

const STORAGE_PREFIX = 'turboPilot.runOptions:';

/** Persist options per task set (workspaceState). */
export function saveOptions(tc: TurboPilot, options: RunOptions) {
  const key = optionsKey(options.tasks);
  if (!key) return;
  const toSave: RunOptions = { ...options, flags: compactFlags(options.flags) };
  void tc.extension.workspaceState.update(STORAGE_PREFIX + key, toSave);
}

export function loadOptions(tc: TurboPilot, tasks: string[]): RunOptions | undefined {
  const key = optionsKey(tasks);
  if (!key) return undefined;
  const saved = tc.extension.workspaceState.get<RunOptions>(STORAGE_PREFIX + key);
  return saved ? defaultRunOptions(saved) : undefined;
}

/**
 * Open the "Run Task with Options" form. `prefill` wins over remembered options for the fields it
 * sets (tasks, scope, packages); flags and pass-through args are restored from the last run.
 */
export async function openRunOptions(tc: TurboPilot, ws: TurboWorkspace, prefill: Partial<RunOptions> = {}) {
  const state = buildState(tc, ws, prefill);
  const title = state.options.tasks.length ? `Run ${state.options.tasks.join(', ')}` : 'Run Turbo Task';
  const [panel, created] = TurboWebviewPanel.createOrShow<RunOptionsToHost, HostToRunOptions>(tc.extension.extensionUri, {
    viewType: 'turboPilot.runOptions',
    title,
    entry: 'runOptions',
    initialState: state,
    iconPath: {
      light: vscode.Uri.joinPath(tc.extension.extensionUri, 'media', 'turbo.svg'),
      dark: vscode.Uri.joinPath(tc.extension.extensionUri, 'media', 'turbo.svg'),
    },
  });
  panel.title = title;
  if (!created) {
    panel.post({ type: 'init', state });
    return;
  }

  let currentWs = ws;
  const wsSub = tc.workspace.onDidChange((next) => {
    if (next) currentWs = next;
  });
  // One dry run at a time: a new one (or closing the panel) kills the previous turbo process.
  let dryRunAbort: AbortController | undefined;
  panel.onDispose(() => {
    wsSub.dispose();
    dryRunAbort?.abort();
  });

  panel.onReady(() => {
    void tc.cli.version(currentWs.root, currentWs.packageManager).then((v) => {
      if (v) panel.post({ type: 'version', turboVersion: v });
    });
  });

  panel.onMessage(async (msg) => {
    switch (msg.type) {
      case 'run': {
        const options = defaultRunOptions(msg.options);
        if (!options.tasks.filter(Boolean).length) {
          void vscode.window.showWarningMessage('Select at least one task to run.');
          return;
        }
        saveOptions(tc, options);
        const args = buildRunArgs(options);
        const env = runEnv(options, config('affectedBase', ''));
        await runTurboTasks(tc, currentWs, args, runLabel(options), env);
        panel.title = `Run ${options.tasks.join(', ')}`;
        return;
      }
      case 'copy': {
        const options = defaultRunOptions(msg.options);
        const args = withDefaultsBeforePassThrough(tc, buildRunArgs(options));
        await vscode.env.clipboard.writeText(displayTurboCommand(tc, currentWs, args, runEnv(options, config('affectedBase', ''))));
        void vscode.window.setStatusBarMessage('$(copy) Turbo command copied to clipboard', 2500);
        return;
      }
      case 'dryRun': {
        const options = defaultRunOptions(msg.options);
        if (!options.tasks.filter(Boolean).length) {
          panel.post({ type: 'dryRunError', message: 'Select at least one task first.', command: '' });
          return;
        }
        saveOptions(tc, options);
        const args = buildRunArgs(options, { dryRun: true });
        const env = runEnv(options, config('affectedBase', ''));
        const command = displayTurboCommand(tc, currentWs, args, env);
        panel.post({ type: 'dryRunStart', command });
        const started = Date.now();
        dryRunAbort?.abort();
        const abort = (dryRunAbort = new AbortController());
        try {
          const json = await tc.cli.json<DryRunJson>(currentWs.root, currentWs.packageManager, args, { timeoutMs: 180_000, env, signal: abort.signal });
          if (abort.signal.aborted) return;
          panel.post({
            type: 'dryRunResult',
            rows: toRows(currentWs, json),
            command,
            turboVersion: json.turboVersion,
            packages: json.packages ?? [],
            durationMs: Date.now() - started,
          });
        } catch (e) {
          if (abort.signal.aborted) return;
          panel.post({ type: 'dryRunError', message: e instanceof Error ? e.message : String(e), command });
        } finally {
          if (dryRunAbort === abort) dryRunAbort = undefined;
        }
        return;
      }
      case 'requestSaved': {
        const key = optionsKey(msg.tasks);
        panel.post({ type: 'savedOptions', key, options: loadOptions(tc, msg.tasks) });
        return;
      }
      case 'openTurboJson':
        await vscode.window.showTextDocument(vscode.Uri.file(currentWs.turboJsonPath));
        return;
    }
  });
}

function buildState(tc: TurboPilot, ws: TurboWorkspace, prefill: Partial<RunOptions>): RunOptionsState {
  const tasks = prefill.tasks ?? [];
  const saved = loadOptions(tc, tasks);
  let options = defaultRunOptions(prefill);
  if (saved) {
    options = defaultRunOptions({
      ...saved,
      ...prefill,
      flags: { ...saved.flags, ...(prefill.flags ?? {}) },
      filter: prefill.filter ? { ...saved.filter, ...prefill.filter } : saved.filter,
      scope: prefill.scope ?? saved.scope,
      watch: prefill.watch ?? saved.watch,
    });
  }
  const scriptNames = new Set<string>();
  ws.packages.forEach((p) => Object.keys(p.scripts).forEach((s) => scriptNames.add(s)));
  return {
    packages: ws.packages.map((p) => ({ name: p.name, relativePath: p.relativePath, isRoot: p.isRoot, scripts: Object.keys(p.scripts) })),
    turboTasks: ws.taskNames,
    scriptNames: [...scriptNames].sort(),
    options,
    commandPrefix: turboPrefix(tc, ws),
    defaultArgs: tc.runs.withRunDefaults(['run']).slice(1),
    affectedBaseSetting: config('affectedBase', ''),
    restored: !!saved,
    workspaceRoot: ws.root,
  };
}

function toRows(ws: TurboWorkspace, json: DryRunJson): DryRunRow[] {
  return (json.tasks ?? []).map((t) => {
    const pkg = ws.packages.find((p) => p.name === t.package);
    return {
      taskId: t.taskId,
      task: t.task,
      package: t.package,
      hash: t.hash,
      cacheStatus: t.cache?.status ?? 'UNKNOWN',
      cacheSource: t.cache?.source,
      timeSaved: t.cache?.timeSaved ?? 0,
      command: t.command,
      directory: t.directory,
      packageJsonPath: pkg?.packageJsonPath ?? (t.directory ? path.join(ws.root, t.directory, 'package.json') : undefined),
      dependencies: t.dependencies ?? [],
      dependents: t.dependents ?? [],
      outputs: t.outputs ?? [],
    };
  });
}

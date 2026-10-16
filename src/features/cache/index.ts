import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { stripAnsi } from '../../core/process';
import { pickTaskName } from '../../core/args';
import { CacheNode, CacheTreeProvider } from './cacheTree';
import { cacheDirs, clearDir, dirStats } from './localCache';
import { currentEnv, turboConfigDirs } from './remoteCache';
import { registerReadonlyDocs, showReadonlyDocument } from './readonlyDocs';
import { showRunSummaryPanel } from './runSummaryPanel';
import { formatBytes, taskLogFileName, timeAgo, describeRun } from './summary';
import { SummaryStore } from './summaryStore';
import { waitForRun } from './runWait';

/** Long-running dev/watch logs can be huge; only the tail is shown in the cleaned view. */
const MAX_LOG_BYTES = 4 * 1024 * 1024;
const PICK_LIMIT = 30;

async function readTail(file: string, max: number): Promise<string> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size <= max) return await fh.readFile('utf8');
    const buf = Buffer.alloc(max);
    await fh.read(buf, 0, max, size - max);
    const text = buf.toString('utf8');
    // Drop the (probably cut) first line.
    return `… (${formatBytes(size - max)} earlier output omitted)\n` + text.slice(text.indexOf('\n') + 1);
  } finally {
    await fh.close();
  }
}

export function register(tc: TurboPilot): void {
  const ctx = tc.extension;
  registerReadonlyDocs(ctx);
  const store = new SummaryStore();
  const tree = new CacheTreeProvider(tc, store);
  const view = vscode.window.createTreeView('turboPilot.cache', { treeDataProvider: tree, showCollapseAll: true });
  ctx.subscriptions.push(tree, view);

  // --- Watchers -------------------------------------------------------------
  let watchers: vscode.Disposable[] = [];
  let runsTimer: NodeJS.Timeout | undefined;
  let allTimer: NodeJS.Timeout | undefined;
  // Changes seen while the view is hidden: refresh once when it is shown again (not on every show).
  let stale = false;
  const scheduleRuns = () => {
    if (!view.visible) return void (stale = true);
    if (runsTimer) clearTimeout(runsTimer);
    runsTimer = setTimeout(() => tree.refreshSection('runs'), 500);
  };
  const scheduleAll = (delay = 500) => {
    if (!view.visible) return void (stale = true);
    if (allTimer) clearTimeout(allTimer);
    allTimer = setTimeout(() => tree.refresh({ daemon: false }), delay);
  };
  const setupWatchers = () => {
    watchers.forEach((w) => w.dispose());
    watchers = [];
    const ws = tc.workspace.current;
    if (!ws) return;
    const watch = (base: string, pattern: string, onChange: () => void) => {
      try {
        const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(base), pattern));
        w.onDidCreate(onChange);
        w.onDidChange(onChange);
        w.onDidDelete(onChange);
        watchers.push(w);
      } catch (e) {
        tc.log.warn(`Cache view: cannot watch ${base}/${pattern}: ${e}`);
      }
    };
    watch(ws.root, '.turbo/runs/*.json', scheduleRuns);
    watch(ws.root, '.turbo/config.json', () => scheduleAll());
    for (const dir of turboConfigDirs(currentEnv())) watch(dir, 'config.json', () => scheduleAll());
  };
  ctx.subscriptions.push(
    { dispose: () => watchers.forEach((w) => w.dispose()) },
    tc.workspace.onDidChange(() => {
      setupWatchers();
      tree.refresh();
    }),
    // A turbo run finished: summaries / local cache may have changed.
    tc.runs.onDidChange(() => scheduleAll(1500)),
    view.onDidChangeVisibility((e) => {
      if (e.visible && stale) {
        stale = false;
        scheduleAll(100);
      }
    }),
    { dispose: () => [runsTimer, allTimer].forEach((t) => t && clearTimeout(t)) },
  );
  setupWatchers();

  // --- Helpers --------------------------------------------------------------
  const runInTerminal = async (args: string[], label: string, after?: () => void) => {
    const ws = await tc.workspace.require();
    if (!ws) return;
    const rec = await tc.runs.runTurbo(ws, args, { raw: true, label });
    void waitForRun(tc, rec).then((r) => {
      tree.refresh({ daemon: false });
      if (r.status === 'succeeded') after?.();
    });
  };

  const pickSummary = async (): Promise<string | undefined> => {
    const ws = await tc.workspace.require();
    if (!ws) return;
    const { summaries } = await store.list(ws.root, PICK_LIMIT);
    if (!summaries.length) {
      const choice = await vscode.window.showInformationMessage(
        'No run summaries found in .turbo/runs. Run a task with --summarize to create one.',
        'Run with --summarize…',
      );
      if (choice) await vscode.commands.executeCommand('turboPilot.cache.runWithSummarize');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      summaries.map((s) => ({
        label: `$(${s.view.success ? 'pass' : 'error'}) ${s.view.taskNames.join(', ') || s.view.shortCommand}`,
        description: timeAgo(s.view.startTime ?? s.mtimeMs),
        detail: `${s.view.command} — ${describeRun(s.view)}`,
        path: s.path,
      })),
      { placeHolder: 'Select a run summary', matchOnDetail: true },
    );
    return pick?.path;
  };

  // --- Commands -------------------------------------------------------------
  ctx.subscriptions.push(
    vscode.commands.registerCommand('turboPilot.refreshCacheView', () => tree.refresh()),

    vscode.commands.registerCommand('turboPilot.login', () => runInTerminal(['login'], 'turbo login')),
    vscode.commands.registerCommand('turboPilot.logout', async () => {
      const ok = await vscode.window.showWarningMessage(
        'Log out of the Turborepo remote cache?',
        { modal: true, detail: 'This runs `turbo logout`, which removes the stored token and revokes it on the server.' },
        'Log Out',
      );
      if (ok) await runInTerminal(['logout'], 'turbo logout');
    }),
    vscode.commands.registerCommand('turboPilot.link', () => runInTerminal(['link'], 'turbo link')),
    vscode.commands.registerCommand('turboPilot.unlink', async () => {
      const ok = await vscode.window.showWarningMessage(
        'Unlink this repository from the remote cache?',
        { modal: true, detail: 'This runs `turbo unlink` and disables Remote Caching for this repository.' },
        'Unlink',
      );
      if (ok) await runInTerminal(['unlink'], 'turbo unlink');
    }),

    vscode.commands.registerCommand('turboPilot.clearLocalCache', async () => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const dirs = cacheDirs(ws.root, ws.turboJson as Record<string, unknown>);
      const existing = (await Promise.all(dirs.map(async (d) => ({ ...d, stats: await dirStats(d.path) })))).filter((d) => d.stats.exists && d.stats.files > 0);
      if (!existing.length) {
        void vscode.window.showInformationMessage('The local Turborepo cache is already empty.');
        return;
      }
      const total = existing.reduce((s, d) => s + d.stats.bytes, 0);
      const entries = existing.reduce((s, d) => s + d.stats.entries, 0);
      const ok = await vscode.window.showWarningMessage(
        `Clear the local Turborepo cache (${formatBytes(total)}, ${entries} entries)?`,
        {
          modal: true,
          detail: `The following folders will be emptied:\n${existing.map((d) => d.path).join('\n')}\n\nThe next run will have to rebuild (or fetch from the remote cache).`,
        },
        'Clear Cache',
      );
      if (!ok) return;
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Clearing local Turborepo cache…' }, async () => {
        for (const d of existing) await clearDir(d.path);
      });
      tc.log.info(`Cleared local cache: ${existing.map((d) => d.path).join(', ')}`);
      void vscode.window.showInformationMessage(`Cleared ${formatBytes(total)} from the local Turborepo cache.`);
      tree.refreshSection('local');
    }),

    vscode.commands.registerCommand('turboPilot.showRunSummary', async (arg?: unknown) => {
      let file: string | undefined;
      if (typeof arg === 'string') file = arg;
      else if (arg instanceof vscode.Uri) file = arg.fsPath;
      else if (arg && typeof arg === 'object' && (arg as CacheNode).kind === 'run') file = (arg as any).summary.path;
      else if (arg && typeof arg === 'object' && (arg as CacheNode).kind === 'task') file = (arg as any).summary.path;
      else if (arg && typeof arg === 'object' && typeof (arg as any).path === 'string') file = (arg as any).path;
      file ??= await pickSummary();
      if (file) await showRunSummaryPanel(tc, store, file);
    }),

    vscode.commands.registerCommand('turboPilot.openTaskLog', async (arg?: unknown) => {
      const ws = await tc.workspace.get();
      let logFile: string | undefined;
      let label = 'task';
      const a = arg as any;
      if (a?.kind === 'task' && a.task?.taskId) {
        logFile = a.task.logFile ?? path.join(a.task.directory, '.turbo', taskLogFileName(a.task.task));
        label = a.task.taskId;
      } else if (a && typeof a === 'object' && (a.logFile || a.directory)) {
        logFile = a.logFile ?? path.join(a.directory, '.turbo', taskLogFileName(a.task ?? ''));
        label = a.taskId ?? path.basename(logFile!);
      } else if (typeof a === 'string' && a.includes('#') && ws) {
        const idx = a.lastIndexOf('#');
        const pkg = ws.packages.find((p) => p.name === a.slice(0, idx));
        if (pkg) logFile = path.join(pkg.absPath, '.turbo', taskLogFileName(a.slice(idx + 1)));
        label = a;
      } else if (typeof a === 'string') {
        logFile = a;
        label = path.basename(a);
      } else if (a instanceof vscode.Uri) {
        logFile = a.fsPath;
        label = path.basename(a.fsPath);
      }
      if (!logFile) {
        void vscode.window.showWarningMessage('Turbo Pilot: no task log to open.');
        return;
      }
      let text: string;
      try {
        text = await readTail(logFile, MAX_LOG_BYTES);
      } catch {
        void vscode.window.showWarningMessage(
          `No log found for ${label} (${logFile}). Turbo writes task logs to <package>/.turbo/turbo-<task>.log after a task runs.`,
        );
        return;
      }
      // eslint-disable-next-line no-control-regex
      if (/\u001b[[\]]/.test(text) || /\r(?!\n)/.test(text)) {
        const clean = stripAnsi(text).replace(/\r\n/g, '\n').replace(/\r(?!\n)/g, '\n');
        await showReadonlyDocument(`${label.replace(/#/g, ' ')}.log`, clean, { key: logFile, language: 'log' });
      } else {
        await vscode.window.showTextDocument(vscode.Uri.file(logFile), { preview: true });
      }
    }),

    // Internal (not contributed): run the last turbo run (or a picked task) with --summarize.
    vscode.commands.registerCommand('turboPilot.cache.runWithSummarize', async () => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const last = tc.runs.all.find((r) => r.turboArgs?.[0] === 'run' && r.cwd === ws.root);
      type Item = vscode.QuickPickItem & { args?: string[] };
      const items: Item[] = [];
      if (last?.turboArgs) {
        const args = last.turboArgs.filter((x) => x !== '--summarize' && !x.startsWith('--summarize='));
        items.push({ label: `$(history) turbo ${args.join(' ')} --summarize`, description: 'last run', args: [...args, '--summarize'] });
      }
      items.push({ label: '$(play) Pick a task…', description: 'turbo run <task> --summarize' });
      const pick = items.length > 1 ? await vscode.window.showQuickPick(items, { placeHolder: 'Run with --summarize to create a run summary' }) : items[0];
      if (!pick) return;
      let args = pick.args;
      if (!args) {
        const task = await pickTaskName(ws, { placeHolder: 'Task to run with --summarize' });
        if (!task) return;
        args = ['run', task, '--summarize'];
      }
      const rec = await tc.runs.runTurbo(ws, args, { label: `turbo ${args.join(' ')}` });
      void waitForRun(tc, rec).then(() => tree.refreshSection('runs'));
    }),
  );
}

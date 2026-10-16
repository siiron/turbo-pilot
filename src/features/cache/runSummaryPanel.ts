import * as vscode from 'vscode';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { TurboWebviewPanel } from '../../core/webviewPanel';
import { diffRuns, RunDiff, RunSummaryView, timeAgo } from './summary';
import { LoadedSummary, SummaryStore } from './summaryStore';
import { splitArgs } from './args';

export interface RunOption {
  path: string;
  id: string;
  label: string;
  startTime?: number;
}

/** Host → webview */
export type RunSummaryOutMsg =
  | { type: 'summary'; view: RunSummaryView; others: RunOption[]; defaultCompare?: string }
  | { type: 'diff'; diff: RunDiff; base: RunOption }
  | { type: 'diffError'; message: string }
  | { type: 'error'; message: string };

/** Webview → host */
export type RunSummaryInMsg =
  | { type: 'openLog'; taskId: string }
  | { type: 'compare'; path: string }
  | { type: 'rerun' }
  | { type: 'openJson' }
  | { type: 'revealDir'; taskId: string };

export function runOption(s: LoadedSummary): RunOption {
  const v = s.view;
  const when = v.startTime ? `${new Date(v.startTime).toLocaleString()} (${timeAgo(v.startTime)})` : '';
  return { path: s.path, id: v.id, label: `${v.shortCommand || v.command} — ${when}`, startTime: v.startTime };
}

export async function showRunSummaryPanel(tc: TurboPilot, store: SummaryStore, file: string) {
  let current: LoadedSummary;
  try {
    current = await store.load(file);
  } catch (e) {
    void vscode.window.showErrorMessage(`Turbo Pilot: cannot read run summary ${path.basename(file)}: ${e instanceof Error ? e.message : e}`);
    return;
  }
  const v = current.view;
  const title = `Run: ${v.taskNames.join(', ') || v.shortCommand || v.id}`;
  const [panel, created] = TurboWebviewPanel.createOrShow<RunSummaryInMsg, RunSummaryOutMsg>(tc.extension.extensionUri, {
    viewType: 'turboPilot.runSummary',
    title,
    entry: 'runSummary',
    key: file,
    retainContextWhenHidden: false,
    iconPath: vscode.Uri.joinPath(tc.extension.extensionUri, 'media', 'turbo.svg'),
  });
  if (!created) return;

  const send = async () => {
    try {
      current = await store.load(file);
      const { summaries } = await store.list(current.view.root, 30);
      const others = summaries.filter((s) => s.path !== file).map(runOption);
      const prev = await store.previousFor(current, current.view.root, summaries);
      panel.post({ type: 'summary', view: current.view, others, defaultCompare: prev?.path });
    } catch (e) {
      panel.post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  };
  panel.onReady(() => void send());

  panel.onMessage(async (msg) => {
    switch (msg.type) {
      case 'openLog': {
        const t = current.view.tasks.find((x) => x.taskId === msg.taskId);
        if (t) await vscode.commands.executeCommand('turboPilot.openTaskLog', { logFile: t.logFile, taskId: t.taskId, directory: t.directory, task: t.task });
        break;
      }
      case 'revealDir': {
        const t = current.view.tasks.find((x) => x.taskId === msg.taskId);
        if (t) await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(t.directory));
        break;
      }
      case 'compare': {
        try {
          const base = await store.load(msg.path);
          const older = (base.view.startTime ?? 0) <= (current.view.startTime ?? 0);
          // Always diff older -> newer
          const diff = older ? diffRuns(base.raw, current.raw, base.path, current.path) : diffRuns(current.raw, base.raw, current.path, base.path);
          panel.post({ type: 'diff', diff, base: runOption(base) });
        } catch (e) {
          panel.post({ type: 'diffError', message: e instanceof Error ? e.message : String(e) });
        }
        break;
      }
      case 'rerun': {
        const ws = await tc.workspace.get();
        if (!ws) return;
        const args = splitArgs(current.view.command).filter((a, i) => !(i === 0 && /(^|[\\/])turbo(\.exe|\.cmd)?$/.test(a)));
        if (!args.includes('--summarize') && !args.some((a) => a.startsWith('--summarize='))) args.push('--summarize');
        await tc.runs.runTurbo({ ...ws, root: current.view.root }, args, { cwd: current.view.root });
        break;
      }
      case 'openJson':
        await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: true });
        break;
    }
  });
}

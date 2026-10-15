import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import { stripAnsi } from '../../core/process';
import { DaemonStatus, execUntilExit, parseDaemonStatus } from '../cache/daemon';
import { formatDuration } from '../cache/summary';

async function status(tc: TurboConsole): Promise<DaemonStatus | undefined> {
  const ws = await tc.workspace.require();
  if (!ws) return;
  const res = await tc.cli.exec(ws.root, ws.packageManager, ['daemon', 'status', '--json'], { timeoutMs: 30_000 });
  return parseDaemonStatus(res.stdout, res.stderr);
}

function describe(s: DaemonStatus): string {
  if (s.running) {
    const parts = ['The turbo daemon is running'];
    if (s.uptimeMs !== undefined) parts.push(`(uptime ${formatDuration(s.uptimeMs)})`);
    else if (s.message) parts.push(`(${s.message})`);
    return parts.join(' ') + '.';
  }
  if (s.unknown) return `Could not determine the daemon status${s.message ? `: ${s.message}` : '.'}`;
  return `The turbo daemon is not running${s.message ? ` — ${s.message}` : '.'}`;
}

function cleanOutput(stdout: string, stderr: string): string {
  return stripAnsi(`${stdout}\n${stderr}`)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^•\s*turbo \d/.test(l))
    .join('\n');
}

export async function daemonStatus(tc: TurboConsole) {
  const s = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Checking turbo daemon status…' },
    () => status(tc),
  );
  if (!s) return;
  void vscode.commands.executeCommand('turboConsole.refreshCacheView');
  const actions = s.running ? ['Restart', 'Stop', ...(s.logFile ? ['Open Log'] : [])] : ['Start'];
  const choice = await vscode.window.showInformationMessage(describe(s), ...actions);
  if (choice === 'Restart' || choice === 'Start') await daemonAction(tc, 'restart');
  else if (choice === 'Stop') await daemonAction(tc, 'stop');
  else if (choice === 'Open Log' && s.logFile) await vscode.window.showTextDocument(vscode.Uri.file(s.logFile), { preview: true });
}

const TITLES = { restart: 'Restarting', stop: 'Stopping', clean: 'Cleaning' } as const;
const DONE = { restart: 'Turbo daemon restarted.', stop: 'Turbo daemon stopped.', clean: 'Turbo daemon stopped and its state was cleaned.' } as const;

export async function daemonAction(tc: TurboConsole, action: 'restart' | 'stop' | 'clean') {
  const ws = await tc.workspace.require();
  if (!ws) return;
  const inv = tc.cli.resolve(ws.root, ws.packageManager);
  const args = [...inv.prefixArgs, 'daemon', action];
  tc.log.info(`$ ${inv.command} ${args.join(' ')}  (cwd: ${ws.root})`);
  const res = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `${TITLES[action]} turbo daemon…` },
    () => execUntilExit(inv.command, args, ws.root, 60_000),
  );
  const out = cleanOutput(res.stdout, res.stderr);
  if (out) tc.log.info(out);
  void vscode.commands.executeCommand('turboConsole.refreshCacheView');
  if (res.timedOut) {
    void vscode.window.showWarningMessage(`turbo daemon ${action} did not finish within 60s.`, 'Show Output').then((c) => c && tc.log.show());
    return;
  }
  if (res.code !== 0) {
    // `daemon stop` when it's not running is not an error worth shouting about.
    if (action === 'stop' && /not running|unable to connect/i.test(out)) {
      void vscode.window.showInformationMessage('The turbo daemon is not running.');
      return;
    }
    const last = out.split('\n').filter(Boolean).slice(-2).join(' ');
    void vscode.window
      .showErrorMessage(`turbo daemon ${action} failed (exit ${res.code})${last ? `: ${last}` : ''}`, 'Show Output')
      .then((c) => c && tc.log.show());
    return;
  }
  void vscode.window.showInformationMessage(DONE[action]);
}

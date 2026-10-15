import * as vscode from 'vscode';
import type { TurboConsole } from '../../core/context';
import type { RunRecord } from '../../core/taskRunService';

/** Resolve once a run started via `tc.runs` is no longer running. */
export function waitForRun(tc: TurboConsole, rec: RunRecord): Promise<RunRecord> {
  return new Promise((resolve) => {
    let sub: vscode.Disposable | undefined;
    const check = () => {
      const r = tc.runs.all.find((x) => x.id === rec.id) ?? rec;
      if (r.status !== 'running') {
        sub?.dispose();
        resolve(r);
        return true;
      }
      return false;
    };
    if (check()) return;
    sub = tc.runs.onDidChange(() => void check());
  });
}

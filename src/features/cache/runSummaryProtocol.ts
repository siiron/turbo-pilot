// Protocol types shared by the run-summary host panel and the runSummary webview.
// Free of vscode / Node imports so the webview bundle can import them safely.
import type { RunDiff, RunSummaryView } from './summary';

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

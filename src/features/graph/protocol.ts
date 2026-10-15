// Message contract between the graph panel host and the graph webview.
import type { AffectedPackage, PackageGraphModel, TaskGraphModel } from './model';

export type GraphMode = 'packages' | 'tasks';

/** Host -> webview */
export type GraphHostMessage =
  | { type: 'workspace'; graph: PackageGraphModel | null; affectedBase: string }
  | { type: 'setMode'; mode: GraphMode }
  | { type: 'focus'; name: string }
  | { type: 'showTasks'; tasks: string[]; packages: string[] }
  | { type: 'showAffected' }
  | { type: 'taskGraphLoading'; requestId: number }
  | { type: 'taskGraph'; requestId: number; model: TaskGraphModel; tasks: string[]; packages: string[] }
  | { type: 'taskGraphError'; requestId: number; message: string }
  | { type: 'affectedLoading' }
  | { type: 'affected'; base: string; packages: AffectedPackage[] }
  | { type: 'affectedError'; base: string; message: string }
  | { type: 'exported'; path: string };

/** Webview -> host */
export type GraphWebviewMessage =
  | { type: 'loadTaskGraph'; requestId: number; tasks: string[]; packages: string[] }
  | { type: 'loadAffected' }
  | { type: 'runTask'; package: string; task: string }
  | { type: 'openLog'; path: string }
  | { type: 'openInput'; directory: string; file: string }
  | { type: 'exportPng'; dataUrl: string; suggestedName: string }
  | { type: 'showTaskGraphPicker' };

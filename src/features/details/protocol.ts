// Message contract between the Package Details panel host and its webview.
import type { GraphTask } from '../graph/model';
import type { PackageDetailsModel } from './model';

/** Host -> webview */
export type DetailsHostMessage =
  | { type: 'model'; model: PackageDetailsModel | null; missing?: string }
  | { type: 'cacheLoading' }
  | { type: 'cacheInfo'; tasks: Record<string, GraphTask>; turboVersion?: string; at: number }
  | { type: 'cacheError'; message: string };

/** Webview -> host */
export type DetailsWebviewMessage =
  | { type: 'run'; task: string }
  | { type: 'loadCache' }
  | { type: 'revealFolder' }
  | { type: 'openRelative'; directory: string; file: string }
  | { type: 'openLog'; path: string }
  | { type: 'refresh' };

// Graph webview state, pure selectors/pruning helpers, and action contract.
import type { VisibilityResult } from '../../features/graph/algorithms';
import type { AffectedPackage, GraphPackage, PackageGraphModel, TaskGraphModel } from '../../features/graph/model';
import type { GraphMode, GraphWebviewMessage } from '../../features/graph/protocol';
import type { GraphTheme } from './theme';

export interface FocusState {
  name: string;
  depth: number;
  includeDependencies: boolean;
  includeDependents: boolean;
}

export interface UiState {
  mode: GraphMode;
  hidden: string[];
  showRoot: boolean;
  groupByFolder: boolean;
  direction: 'TB' | 'LR';
  focus?: FocusState;
  trace?: { from: string; to: string; all: boolean };
  traceFrom: string;
  traceTo: string;
  traceAll: boolean;
  focusDepth: number;
  focusDeps: boolean;
  focusDependents: boolean;
  showAffected: boolean;
  taskSelection: string[];
  taskPackages: string[];
  sidebarCollapsed: boolean;
}

export type Load<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; value: T }
  | { status: 'error'; message: string };

export interface GraphState {
  ui: UiState;
  graph: PackageGraphModel | null | undefined; // undefined = not received yet
  affectedBase: string;
  affected: Load<AffectedPackage[]>;
  applyAffectedWhenLoaded: boolean;
  taskGraph: Load<TaskGraphModel>;
  taskGraphKey: string;
  taskRequestId: number;
  selected: string | undefined;
  pkgSearch: string;
  taskPkgSearch: string;
  taskDebounce: number | undefined;
  toast: string | undefined;
  lastVis: VisibilityResult | undefined;
  theme: GraphTheme;
}

export interface GraphActions {
  send(msg: GraphWebviewMessage): void;
  save(): void;
  renderAll(): void;
  renderGraph(forceLayout?: boolean): void;
  renderSidebar(): void;
  renderToolbar(): void;
  renderPackageList(): void;
  renderBanner(): void;
  select(id: string | undefined, center?: boolean): void;
  setMode(mode: GraphMode): void;
  setDirection(dir: 'TB' | 'LR'): void;
  setHidden(hidden: string[]): void;
  toggleHidden(name: string, hide: boolean): void;
  selectAll(): void;
  setFocus(name: string | undefined): void;
  updateFocusOptions(): void;
  clearTrace(): void;
  clearAffected(): void;
  showAffected(force?: boolean): void;
  showTasks(tasks: string[], packages: string[]): void;
  scheduleTaskLoad(): void;
  loadTaskGraph(force?: boolean): void;
  ensureNodeVisible(name: string): void;
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  runLayout(fit?: boolean): void;
  exportPng(): void;
}

const defaults: UiState = {
  mode: 'packages',
  hidden: [],
  showRoot: false,
  groupByFolder: false,
  direction: 'TB',
  traceFrom: '',
  traceTo: '',
  traceAll: false,
  focusDepth: 0,
  focusDeps: true,
  focusDependents: true,
  showAffected: false,
  taskSelection: [],
  taskPackages: [],
  sidebarCollapsed: false,
};

function createUiState(persisted?: Partial<UiState>): UiState {
  return { ...defaults, ...(persisted ?? {}) };
}

export function createGraphState(theme: GraphTheme, persisted?: Partial<UiState>): GraphState {
  return {
    ui: createUiState(persisted),
    graph: undefined,
    affectedBase: 'main',
    affected: { status: 'idle' },
    applyAffectedWhenLoaded: false,
    taskGraph: { status: 'idle' },
    taskGraphKey: '',
    taskRequestId: 0,
    selected: undefined,
    pkgSearch: '',
    taskPkgSearch: '',
    taskDebounce: undefined,
    toast: undefined,
    lastVis: undefined,
    theme,
  };
}

export function pkgByName(state: GraphState): Map<string, GraphPackage> {
  return new Map((state.graph?.packages ?? []).map((p) => [p.name, p]));
}

export function affectedNames(state: GraphState): Set<string> {
  return new Set(state.affected.status === 'ok' ? state.affected.value.map((a) => a.name) : []);
}

export function affectedReason(state: GraphState, name: string): string {
  return state.affected.status === 'ok' ? (state.affected.value.find((a) => a.name === name)?.reason ?? '') : '';
}

export function kindColor(theme: GraphTheme, p: Pick<GraphPackage, 'kind'>): string {
  return p.kind === 'app' ? theme.app : p.kind === 'root' ? theme.root : theme.pkg;
}

/** Drop references to packages or tasks that no longer exist after a workspace reload. */
export function pruneUiForWorkspace(ui: UiState, graph: PackageGraphModel): void {
  const names = new Set(graph.packages.map((p) => p.name));
  ui.hidden = ui.hidden.filter((n) => names.has(n));
  if (ui.focus && !names.has(ui.focus.name)) ui.focus = undefined;
  if (ui.trace && (!names.has(ui.trace.from) || !names.has(ui.trace.to))) ui.trace = undefined;
  const tasks = new Set(graph.turboTaskNames);
  ui.taskSelection = ui.taskSelection.filter((t) => tasks.has(t));
  ui.taskPackages = ui.taskPackages.filter((p) => names.has(p));
}

export function exportPngFilename(ui: Pick<UiState, 'mode' | 'taskSelection'>): string {
  return ui.mode === 'packages'
    ? 'package-graph.png'
    : `task-graph-${(ui.taskSelection.join('-') || 'tasks').replace(/[^\w.-]+/g, '_')}.png`;
}

// Generate webview state, pure helpers/validation (no vscode/DOM imports), and action contract.
import {
  type Answer,
  initialAnswer,
  isGitHubUrl,
  isRequired,
  isSupported,
  matchesWorkspaceGlobs,
  suggestDestination,
  validatePackageName,
} from '../../features/generate/genArgs';
import type { GenerateState, GeneratorInfo, PromptInfo, WebviewMessage, WorkspaceGenOptions } from '../../features/generate/types';

export const WORKSPACE_ID = 'workspace';

export interface Persisted {
  selected?: string;
  onlyRequired?: boolean;
  answers?: Record<string, Record<string, Answer>>;
  workspace?: Partial<WorkspaceGenOptions>;
}

export interface GenStatus {
  kind: 'running' | 'ok' | 'error';
  label: string;
  files?: string[];
}

export interface GenUiState {
  state: GenerateState;
  selected: string | undefined;
  appliedSelect: string | undefined;
  onlyRequired: boolean;
  search: string;
  answers: Record<string, Record<string, Answer>>;
  ws: WorkspaceGenOptions;
  destinationTouched: boolean;
  showErrors: boolean;
  status: GenStatus | undefined;
}

export interface GenActions {
  send(msg: WebviewMessage): void;
  save(): void;
  render(): void;
  rerenderMain(): void;
}

/** Infer app/package from the Explorer folder (`apps/...` → `app`, `packages|libs/...` → `package`). */
export function inferTypeFromFolder(folder: string | undefined): 'app' | 'package' | undefined {
  if (!folder) return undefined;
  if (/^apps?(\/|$)/.test(folder)) return 'app';
  if (/^(packages|libs?)(\/|$)/.test(folder)) return 'package';
  return undefined;
}

export function applyFolderType(ws: WorkspaceGenOptions, folder: string | undefined): void {
  const inferred = inferTypeFromFolder(folder);
  if (inferred) ws.type = inferred;
}

export function createGenUiState(initial: GenerateState | undefined, persisted: Persisted = {}): GenUiState {
  const state: GenerateState = initial ?? { loading: true, packages: [], workspaceGlobs: [] };
  const ws: WorkspaceGenOptions = {
    name: '',
    type: 'package',
    method: 'empty',
    dependencies: [],
    dependencyType: 'dependencies',
    ...(persisted.workspace ?? {}),
  };
  applyFolderType(ws, state.folder);
  return {
    state,
    selected: state.select || persisted.selected,
    appliedSelect: state.select,
    onlyRequired: !!persisted.onlyRequired,
    search: '',
    answers: persisted.answers ?? {},
    ws,
    destinationTouched: false,
    showErrors: false,
    status: undefined,
  };
}

export function generators(s: GenUiState): GeneratorInfo[] {
  return s.state.discovery?.generators ?? [];
}

export function currentGenerator(s: GenUiState): GeneratorInfo | undefined {
  return generators(s).find((g) => g.id === s.selected);
}

export function workspaceLabel(w: string): string {
  return w === 'root' ? 'Repository root' : w;
}

const PATH_PROMPT = /(^|[^a-z])(path|dir|directory|dest|destination|folder|location|target)([^a-z]|$)/i;

export function relativeTo(from: string, to: string): string {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = norm(from);
  const t = norm(to);
  if (!f) return t;
  if (t === f) return '.';
  return t.startsWith(`${f}/`) ? t.slice(f.length + 1) : t;
}

export function joinRoot(root: string | undefined, rel: string): string {
  const r = root ?? '';
  const sep = r.includes('\\') ? '\\' : '/';
  return r + sep + rel.split('/').join(sep);
}

export function answersFor(s: GenUiState, g: GeneratorInfo): Record<string, Answer> {
  if (!s.answers[g.id]) {
    const a: Record<string, Answer> = {};
    const root = (s.state.root ?? '').replace(/\\/g, '/');
    const base = relativeTo(root, g.destBasePath.replace(/\\/g, '/'));
    for (const p of g.prompts) {
      a[p.name] = initialAnswer(p);
      const isText = (p.type || 'input') === 'input';
      if (isText && s.state.folder !== undefined && PATH_PROMPT.test(p.name) && !a[p.name]) {
        a[p.name] = base === '.' ? s.state.folder : relativeTo(base, s.state.folder);
      }
    }
    s.answers[g.id] = a;
  }
  return s.answers[g.id];
}

export function pickDefaultSelection(s: GenUiState): void {
  const gens = generators(s);
  if (s.selected && (s.selected === WORKSPACE_ID || gens.some((g) => g.id === s.selected))) return;
  if (s.state.loading && s.selected) return;
  const fromFolder = s.state.folderPackage ? gens.find((g) => g.workspace === s.state.folderPackage) : undefined;
  s.selected = fromFolder?.id ?? gens[0]?.id ?? WORKSPACE_ID;
}

export function promptNote(p: PromptInfo): string | undefined {
  if (p.conditional) return 'Asked in the terminal when its condition applies (conditional prompt).';
  if (!isSupported(p)) return `"${p.type}" prompts are answered in the terminal.`;
  if (p.dynamicChoices) return 'Choices depend on earlier answers — answered in the terminal.';
  return undefined;
}

export function promptFieldError(p: PromptInfo, value: Answer, showErrors: boolean): string | undefined {
  if (!showErrors || promptNote(p)) return undefined;
  if (isRequired(p) && (value === undefined || value === '' || (typeof value === 'string' && !value.trim()))) {
    return 'This value is required.';
  }
  return undefined;
}

export function missingRequiredPrompts(g: GeneratorInfo, a: Record<string, Answer>): PromptInfo[] {
  if (g.dynamicPrompts) return [];
  return g.prompts.filter((p) => !p.hidden && !promptNote(p) && isRequired(p) && (a[p.name] === undefined || String(a[p.name]).trim() === ''));
}

export function wsDestinationDefault(s: GenUiState): string {
  return suggestDestination(s.state.workspaceGlobs, s.ws.type, s.ws.name, s.state.folder);
}

export function workspaceErrors(ws: WorkspaceGenOptions, state: GenerateState): Record<string, string | undefined> {
  const e: Record<string, string | undefined> = {};
  const trimmedName = ws.name.trim();
  e.name = validatePackageName(ws.name);
  if (trimmedName && state.packages.some((p) => p.name === trimmedName)) {
    e.name = `A package named "${trimmedName}" already exists`;
  }
  if (ws.method === 'copy') {
    if (!ws.copySource?.trim()) e.copySource = 'Choose a package to copy or enter a GitHub URL';
    else if (ws.copySource.includes('://') && !isGitHubUrl(ws.copySource)) e.copySource = 'Only GitHub URLs are supported';
  }
  const dest = (ws.destination ?? '').trim();
  if (dest && state.workspaceGlobs.length && !matchesWorkspaceGlobs(dest, state.workspaceGlobs)) {
    e.destinationWarn = `Not matched by the workspace globs (${state.workspaceGlobs.join(', ')}); turbo will reject it.`;
  }
  const normDest = dest.replace(/\\/g, '/').replace(/\/+$/, '');
  if (dest && state.packages.some((p) => p.relativePath === normDest)) {
    e.destination = 'A package already exists at this location';
  }
  return e;
}

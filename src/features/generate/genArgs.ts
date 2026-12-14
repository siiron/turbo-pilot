// Pure helpers for `turbo gen` (no vscode / node imports) — also bundled into the webview for the
// live command preview.
//
// How `turbo gen <generator> --args a b c` maps answers (verified against @turbo/gen 2.11 / node-plop):
//  * answers are positional, in prompt order; `_` (or `__`, …) skips a prompt so it is asked
//    interactively; missing trailing answers are asked interactively too.
//  * prompts with a `when` *function* cannot be bypassed (turbo errors) → must be `_`.
//  * confirm: yes/y/true/t or no/n/false/f.
//  * list/rawlist/expand: the choice's value, key or name (case-insensitive) or its index in the
//    choices array (separators count); the first matching choice wins.
//  * checkbox: comma separated list of tokens as above; "" = none.
//  * everything else: the raw string (then `filter`/`validate` run as usual).
// NB: `turbo gen run <name> --args …` drops both the name and the args in turbo 2.x, so the
// top-level form `turbo gen <name> --args …` is used.
import type { GeneratorInfo, PromptChoice, PromptInfo, WorkspaceGenOptions } from './types';

const SUPPORTED_TYPES = new Set(['input', 'password', 'number', 'confirm', 'list', 'rawlist', 'expand', 'checkbox', 'editor']);
const RESERVED_NAMES = new Set(['run', 'r', 'workspace', 'w', 'help']);

export type Answer = string | number | boolean | number[] | undefined;

export interface EncodedArgs {
  /** Args after the turbo binary, e.g. ["gen", "react-component", "--args", "Button", "css"]. */
  args: string[];
  /** Prompts that will be asked in the terminal, with the reason. */
  interactive: Array<{ name: string; reason: string }>;
  /** True when no answer could be passed at all. */
  fullyInteractive: boolean;
}

export function isSupported(p: PromptInfo): boolean {
  return SUPPORTED_TYPES.has(p.type || 'input');
}

function isTextual(p: PromptInfo) {
  return ['input', 'password', 'editor'].includes(p.type || 'input');
}

function hasStaticDefault(p: PromptInfo) {
  return p.default !== undefined && p.default !== null && p.default !== '' && !p.dynamicDefault;
}

/** Prompts the user has to fill in (text-like prompts without a default, or with a validator). */
export function isRequired(p: PromptInfo): boolean {
  if (p.hidden) return false;
  if (p.type === 'editor') return !!p.hasValidate;
  if (isTextual(p) || p.type === 'number') return !hasStaticDefault(p) || !!p.hasValidate;
  return false;
}

/** Selectable (non-separator, enabled) choices. */
export function selectableChoices(p: PromptInfo): PromptChoice[] {
  return (p.choices ?? []).filter((c) => !c.separator && !c.disabled);
}

function sameValue(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** Index (into p.choices) of the default choice for list-like prompts. */
function defaultChoiceIndex(p: PromptInfo): number | undefined {
  const choices = p.choices ?? [];
  const selectable = selectableChoices(p);
  if (!selectable.length) return undefined;
  const d = p.dynamicDefault ? undefined : p.default;
  if (typeof d === 'number' && Number.isInteger(d) && choices[d] && !choices[d].separator) return choices[d].index;
  if (d !== undefined) {
    const byValue = selectable.find((c) => sameValue(c.value, d) || c.name === d);
    if (byValue) return byValue.index;
  }
  return selectable[0].index;
}

/** Initial form value for a prompt. */
export function initialAnswer(p: PromptInfo): Answer {
  const d = p.dynamicDefault ? undefined : p.default;
  switch (p.type || 'input') {
    case 'confirm':
      return typeof d === 'boolean' ? d : false;
    case 'number':
      return typeof d === 'number' ? d : typeof d === 'string' && d.trim() !== '' && !Number.isNaN(Number(d)) ? Number(d) : undefined;
    case 'list':
    case 'rawlist':
    case 'expand':
      return defaultChoiceIndex(p);
    case 'checkbox': {
      const selected = selectableChoices(p).filter((c) => c.checked || (Array.isArray(d) && d.some((v) => sameValue(v, c.value))));
      return selected.map((c) => c.index);
    }
    default:
      return d === undefined || d === null ? '' : String(d);
  }
}

function lc(v: unknown, token: string) {
  return typeof v === 'string' && v.toLowerCase() === token.toLowerCase();
}

/** Mirrors node-plop's choice matching (value | key | name | index). */
function choiceMatches(c: PromptChoice, token: string) {
  return (c.valueType === 'string' && lc(c.value, token)) || lc(c.key, token) || lc(c.name, token) || String(c.index) === token;
}

/** Shortest readable token that selects `choice` unambiguously, or undefined. */
export function choiceToken(p: PromptInfo, choice: PromptChoice, forCheckbox = false): string | undefined {
  const choices = p.choices ?? [];
  const candidates = [choice.valueType === 'string' ? String(choice.value) : undefined, choice.name, choice.key, String(choice.index)];
  for (const t of candidates) {
    if (t === undefined || t === '' || /^_+$/.test(t) || t.startsWith('-') || /[\r\n]/.test(t)) continue;
    if (forCheckbox && t.includes(',')) continue;
    if (choices.find((c) => choiceMatches(c, t)) === choice) return t;
  }
  return undefined;
}

type Encoded = { token: string } | { interactive: string };

function encodeNumberAnswer(p: PromptInfo, value: Answer): Encoded {
  if (value === undefined || value === '' || !Number.isFinite(Number(value))) {
    return hasStaticDefault(p) ? { token: String(p.default) } : { interactive: 'no value' };
  }
  const s = String(value);
  return s.startsWith('-') ? { interactive: 'negative numbers are asked in the terminal' } : { token: s };
}

function encodeListAnswer(p: PromptInfo, value: Answer): Encoded {
  if (p.dynamicChoices) return { interactive: 'choices are computed at runtime' };
  const choice = (p.choices ?? []).find((c) => c.index === value);
  if (!choice) return { interactive: 'no choice selected' };
  const token = choiceToken(p, choice);
  return token ? { token } : { interactive: 'choice cannot be expressed as text' };
}

function encodeCheckboxAnswer(p: PromptInfo, value: Answer): Encoded {
  if (p.dynamicChoices) return { interactive: 'choices are computed at runtime' };
  const idx = Array.isArray(value) ? value : [];
  if (!idx.length) return { interactive: 'nothing selected' };
  const tokens: string[] = [];
  for (const i of idx) {
    const choice = (p.choices ?? []).find((c) => c.index === i);
    const token = choice && choiceToken(p, choice, true);
    if (!token) return { interactive: 'a selected choice cannot be expressed as text' };
    tokens.push(token);
  }
  return { token: tokens.join(',') };
}

function encodeTextAnswer(p: PromptInfo, value: Answer): Encoded {
  let s = value === undefined || value === null ? '' : String(value);
  if (s === '') {
    if (!hasStaticDefault(p)) return { interactive: 'no value' };
    s = String(p.default);
  }
  if (/^_+$/.test(s)) return { interactive: 'value "_" is reserved by turbo gen' };
  if (s.startsWith('-')) return { interactive: 'values starting with "-" are asked in the terminal' };
  if (/[\r\n]/.test(s)) return { interactive: 'multi-line values are asked in the terminal' };
  return { token: s };
}

/** Encode one answer as a --args token. */
export function encodeAnswer(p: PromptInfo, value: Answer): Encoded {
  if (p.conditional) return { interactive: 'conditional prompt (`when`)' };
  if (p.hidden) return { interactive: 'never asked (`when: false`)' };
  if (!isSupported(p)) return { interactive: `"${p.type}" prompts can't be answered via --args` };
  switch (p.type || 'input') {
    case 'confirm':
      return { token: value ? 'true' : 'false' };
    case 'number':
      return encodeNumberAnswer(p, value);
    case 'list':
    case 'rawlist':
    case 'expand':
      return encodeListAnswer(p, value);
    case 'checkbox':
      return encodeCheckboxAnswer(p, value);
    default:
      return encodeTextAnswer(p, value);
  }
}

/** `turbo gen <name> --args …` for a custom generator. */
export function buildCustomArgs(gen: GeneratorInfo, answers: Record<string, Answer>, forceInteractive = false): EncodedArgs {
  const interactive: EncodedArgs['interactive'] = [];
  if (gen.dynamicPrompts || forceInteractive) {
    return {
      args: ['gen', gen.runName],
      interactive: gen.prompts.map((p) => ({ name: p.name, reason: forceInteractive ? 'interactive mode' : 'prompts are computed at runtime' })),
      fullyInteractive: true,
    };
  }
  const tokens: string[] = [];
  for (const p of gen.prompts) {
    const enc = encodeAnswer(p, answers[p.name]);
    if ('token' in enc) tokens.push(enc.token);
    else {
      tokens.push('_');
      if (!p.hidden) interactive.push({ name: p.name, reason: enc.interactive });
    }
  }
  while (tokens.length && tokens[tokens.length - 1] === '_') tokens.pop();
  const args = ['gen', gen.runName];
  if (tokens.length) args.push('--args', ...tokens);
  return { args, interactive, fullyInteractive: tokens.length === 0 && gen.prompts.length > 0 };
}

/** Assign `runName` (what to pass to `turbo gen`) to every generator. */
export function assignRunNames<T extends Pick<GeneratorInfo, 'name' | 'workspace'> & Partial<Pick<GeneratorInfo, 'runName' | 'ambiguous'>>>(gens: T[]): T[] {
  const counts = new Map<string, number>();
  gens.forEach((g) => counts.set(g.name, (counts.get(g.name) ?? 0) + 1));
  for (const g of gens) {
    const unique = counts.get(g.name) === 1;
    const qualifiable = !g.workspace.includes('/');
    if (unique && !RESERVED_NAMES.has(g.name) && !g.name.includes('/')) {
      g.runName = g.name;
      g.ambiguous = false;
    } else if (qualifiable) {
      g.runName = `${g.workspace}/${g.name}`;
      g.ambiguous = false;
    } else {
      // turbo splits "a/b" at the first "/", so scoped workspaces can't be qualified.
      g.runName = g.name;
      g.ambiguous = !unique || RESERVED_NAMES.has(g.name);
    }
  }
  return gens;
}

// ---------------------------------------------------------------------------------------------
// Built-in workspace generator

export function packageBaseName(name: string): string {
  const n = name.trim();
  return (n.startsWith('@') && n.includes('/') ? n.slice(n.indexOf('/') + 1) : n).replace(/[^\w.-]+/g, '-');
}

function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/^\.\//, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matchesWorkspaceGlobs(dest: string, globs: string[]): boolean {
  const d = dest.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!d || d.startsWith('..') || /^[a-zA-Z]:|^\//.test(d)) return false;
  const pos = globs.filter((g) => !g.startsWith('!'));
  const neg = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1));
  return pos.some((g) => globToRegExp(g).test(d)) && !neg.some((g) => globToRegExp(g).test(d));
}

/** Parent folder (static prefix) of a workspace glob, e.g. "packages/*" → "packages". */
function globDir(glob: string): string {
  const parts = glob.replace(/^\.\//, '').split('/');
  const idx = parts.findIndex((p) => /[*?[{]/.test(p));
  return (idx < 0 ? parts.slice(0, -1) : parts.slice(0, idx)).join('/');
}

function suggestFromFolder(globs: string[], folder: string, base: string): string | undefined {
  const f = folder.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!f) return undefined;
  if (matchesWorkspaceGlobs(`${f}/${base}`, globs)) return `${f}/${base}`;
  if (!matchesWorkspaceGlobs(f, globs)) return undefined;
  const parent = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
  return parent ? `${parent}/${base}` : base;
}

function pickPreferredDir(globs: string[], type: 'app' | 'package'): string {
  const dirs = globs.filter((g) => !g.startsWith('!')).map(globDir).filter(Boolean);
  const pattern = type === 'app' ? /(^|\/)apps?$/ : /(^|\/)(packages|libs?|modules)$/;
  return dirs.find((d) => pattern.test(d)) ?? dirs[0] ?? (type === 'app' ? 'apps' : 'packages');
}

export function suggestDestination(globs: string[], type: 'app' | 'package', name: string, folder?: string): string {
  const base = packageBaseName(name) || (type === 'app' ? 'my-app' : 'my-package');
  const fromFolder = folder ? suggestFromFolder(globs, folder, base) : undefined;
  return fromFolder ?? `${pickPreferredDir(globs, type)}/${base}`;
}

export function buildWorkspaceArgs(o: WorkspaceGenOptions): string[] {
  const args = ['gen', 'workspace'];
  if (o.name.trim()) args.push(`--name=${o.name.trim()}`);
  args.push(`--type=${o.type}`);
  if (o.method === 'copy') {
    const src = o.copySource?.trim();
    args.push(src ? `--copy=${src}` : '--copy');
    if (o.examplePath?.trim()) args.push(`--example-path=${o.examplePath.trim()}`);
  } else {
    args.push('--empty');
  }
  if (o.destination?.trim()) args.push(`--destination=${o.destination.trim().replace(/\\/g, '/')}`);
  if (o.showAllDependencies) args.push('--show-all-dependencies');
  return args;
}

export function validatePackageName(name: string): string | undefined {
  const n = name.trim();
  if (!n) return 'Name is required';
  if (n.length > 214) return 'Name is too long';
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(n)) return 'Must be a valid npm package name (lowercase, no spaces)';
  return undefined;
}

/** Version range turbo uses for internal dependencies. */
export function internalDependencyVersion(pm: string | undefined): string {
  return pm === 'pnpm' ? 'workspace:*' : '*';
}

export function isGitHubUrl(s: string) {
  return /^https?:\/\/(www\.)?github\.com\//i.test(s.trim());
}

/** Display form of a command line (POSIX-ish quoting, for previews only). */
export function displayCommand(args: string[], bin = 'turbo'): string {
  const q = (a: string) => (a === '' ? '""' : /^[\w@%+=:,./#^\-*!~$]+$/.test(a) ? a : `"${a.replace(/(["\\$`])/g, '\\$1')}"`);
  return [bin, ...args].map(q).join(' ');
}

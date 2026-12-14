// Pure hover / document-link presentation helpers (no vscode imports).
import { ROOT_PACKAGE } from '../../core/types';
import {
  collectTaskRefs,
  describeRef,
  parseTaskRef,
  resolveRefTargets,
  taskDefinition,
  type LangModel,
  type ParsedRef,
  type RefTarget,
  type TaskRef,
  type TurboFileInfo,
} from './turboJsonAnalysis';

const MAX_HOVER_TARGETS = 15;
const MAX_DEF_JSON = 1200;

function mdEscape(s: string): string {
  return s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (c) => `\\${c}`);
}

function codeSpan(s: string): string {
  const t = s.length > 120 ? `${s.slice(0, 117)}…` : s;
  return `\`${t.replace(/`/g, "'")}\``;
}

function definitionSummary(def: Record<string, unknown> | undefined): string {
  if (!def) return '';
  const json = JSON.stringify(def, null, 2);
  const body = json.length > MAX_DEF_JSON ? `${json.slice(0, MAX_DEF_JSON)}\n…` : json;
  return `\n\n\`\`\`json\n${body}\n\`\`\``;
}

/** Markdown body for a turbo.json task-ref hover (excluding the range). */
export function turboRefHoverMarkdown(ref: TaskRef, model: LangModel, info: TurboFileInfo, turboText: string): string {
  const header = `**${mdEscape(ref.value)}** — ${describeRef(ref)}\n\n`;
  if (ref.kind === 'extends') return header;
  const targets = resolveRefTargets(model, ref, info);
  const parsed = parseTaskRef(ref.value);
  return header + formatHoverTargets(ref, targets, parsed) + formatHoverDefinition(ref, info, parsed, turboText);
}

function formatHoverTargets(ref: TaskRef, targets: RefTarget[], parsed: ParsedRef): string {
  if (!targets.length) {
    return parsed.legacyEnv ? '' : `_No package has a \`${parsed.task}\` script._`;
  }
  const verb = ref.kind === 'key' ? 'Applies to' : 'Targets';
  const lines = [`${verb} ${targets.length} package${targets.length === 1 ? '' : 's'}:\n\n`];
  for (const t of targets.slice(0, MAX_HOVER_TARGETS)) {
    const name = t.pkg.isRoot ? ROOT_PACKAGE : t.pkg.name;
    lines.push(`- \`${name}\`: ${codeSpan(t.command ?? '')}\n`);
  }
  if (targets.length > MAX_HOVER_TARGETS) lines.push(`- … and ${targets.length - MAX_HOVER_TARGETS} more\n`);
  return lines.join('');
}

function formatHoverDefinition(ref: TaskRef, info: TurboFileInfo, parsed: ParsedRef, turboText: string): string {
  if (ref.kind === 'key' || !info.isRoot) return '';
  const key = parsed.pkg !== undefined ? `${parsed.pkg}#${parsed.task}` : parsed.task;
  const def = taskDefinition(turboText, key) ?? (parsed.pkg && parsed.pkg !== ROOT_PACKAGE ? taskDefinition(turboText, parsed.task) : undefined);
  return def ? `\n\nturbo.json definition:${definitionSummary(def)}` : '';
}

export interface LocatedTurboTask {
  file: string;
  /** Path relative to workspace root, forward slashes. */
  relativePath: string;
  key: string;
  definition?: Record<string, unknown>;
}

/** Markdown body for a package.json script hover. */
export function packageScriptHoverMarkdown(scriptName: string, isRootPackage: boolean, located: LocatedTurboTask[]): string {
  if (!located.length) return missingScriptHover(scriptName, isRootPackage);
  const parts = located.map((l) => {
    const where = l.relativePath || 'turbo.json';
    return `**turbo task** \`${l.key}\` in \`${where}\`${definitionSummary(l.definition)}\n\n`;
  });
  parts.push(formatDependsOnSection(located[0].definition));
  return parts.join('');
}

function missingScriptHover(scriptName: string, isRootPackage: boolean): string {
  const lead = `**${mdEscape(scriptName)}** is not configured in turbo.json.\n\n`;
  const tip = isRootPackage
    ? `Add a \`"//#${scriptName}"\` task to turbo.json to run it with \`turbo run\`.`
    : `\`turbo run ${scriptName}\` will not run this script until a \`"${scriptName}"\` task is added to turbo.json.`;
  return lead + tip;
}

function formatDependsOnSection(definition: Record<string, unknown> | undefined): string {
  const dependsOn = (definition?.dependsOn as string[] | undefined) ?? [];
  if (!dependsOn.length) return '';
  const lines = ['Before it runs:\n\n'];
  for (const dep of dependsOn) {
    const desc = describeRef({ kind: 'dependsOn', value: dep, start: 0, end: 0 }).replace(/^Must complete first: /, '');
    lines.push(`- \`${dep}\`: ${desc}\n`);
  }
  return lines.join('');
}

export interface ScriptLocationHint {
  /** 0-based line */
  line: number;
  /** 0-based character */
  character: number;
}

export interface DocumentLinkDesc {
  /** Range covering the string contents (excluding quotes). */
  start: number;
  end: number;
  targetPath: string;
  line?: number;
  character?: number;
  tooltip: string;
}

/**
 * Resolve unambiguous turbo.json document links (pkg#task → package.json script, extends "//" → root turbo.json).
 * `locateScript` returns the script key position inside package.json when available.
 */
export function resolveDocumentLinks(
  text: string,
  model: LangModel,
  info: TurboFileInfo,
  rootTurboJsonPath: string,
  locateScript: (packageJsonPath: string, script: string) => ScriptLocationHint | undefined,
): DocumentLinkDesc[] {
  const links: DocumentLinkDesc[] = [];
  for (const ref of collectTaskRefs(text)) {
    const start = ref.start + 1;
    const end = ref.end - 1;
    const extendsRoot = linkForExtendsRoot(ref, info, rootTurboJsonPath, start, end);
    if (extendsRoot) {
      links.push(extendsRoot);
      continue;
    }
    const scriptLink = linkForExplicitPackageTask(ref, model, info, locateScript, start, end);
    if (scriptLink) links.push(scriptLink);
  }
  return links;
}

function linkForExtendsRoot(
  ref: TaskRef,
  info: TurboFileInfo,
  rootTurboJsonPath: string,
  start: number,
  end: number,
): DocumentLinkDesc | undefined {
  if (ref.kind !== 'extends' || ref.value !== ROOT_PACKAGE || info.isRoot) return undefined;
  return { start, end, targetPath: rootTurboJsonPath, tooltip: 'Open root turbo.json' };
}

function linkForExplicitPackageTask(
  ref: TaskRef,
  model: LangModel,
  info: TurboFileInfo,
  locateScript: (packageJsonPath: string, script: string) => ScriptLocationHint | undefined,
  start: number,
  end: number,
): DocumentLinkDesc | undefined {
  if (ref.kind === 'extends' || parseTaskRef(ref.value).pkg === undefined) return undefined;
  const [target] = resolveRefTargets(model, ref, info);
  if (!target) return undefined;
  const loc = locateScript(target.pkg.packageJsonPath, target.script);
  if (!loc) return undefined;
  return {
    start,
    end,
    targetPath: target.pkg.packageJsonPath,
    line: loc.line,
    character: loc.character,
    tooltip: `Open "${target.script}" script in ${target.pkg.isRoot ? 'root' : target.pkg.name} package.json`,
  };
}

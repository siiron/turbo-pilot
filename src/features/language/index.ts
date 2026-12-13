import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboPilot } from '../../core/context';
import { config } from '../../core/context';
import { ROOT_PACKAGE, TurboWorkspace } from '../../core/types';
import {
  analyzeTurboJson,
  collectTaskRefs,
  completionCandidates,
  describeRef,
  findScriptRange,
  findTaskKeyRange,
  getCompletionContext,
  LangModel,
  parseTaskRef,
  pipelineKeyRange,
  refAtOffset,
  resolveRefTargets,
  scriptAtOffset,
  Severity,
  taskDefinition,
  TurboFileInfo,
} from './turboJsonAnalysis';

const TURBO_SELECTOR: vscode.DocumentSelector = [
  { scheme: 'file', pattern: '**/turbo.json' },
  { scheme: 'file', pattern: '**/turbo.jsonc' },
];
const PACKAGE_SELECTOR: vscode.DocumentSelector = [{ scheme: 'file', pattern: '**/package.json' }];
const SOURCE = 'turbo';

const enabled = () => config('enableLanguageFeatures', true);

function isTurboJson(uri: vscode.Uri) {
  const base = path.basename(uri.fsPath);
  return uri.scheme === 'file' && (base === 'turbo.json' || base === 'turbo.jsonc') && !uri.fsPath.includes(`${path.sep}node_modules${path.sep}`);
}

function samePath(a: string, b: string) {
  return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

function toModel(ws: TurboWorkspace): LangModel {
  const defs = ws.turboJson.tasks ?? ws.turboJson.pipeline ?? {};
  return {
    packages: ws.packages.map((p) => ({
      name: p.name,
      relativePath: p.relativePath,
      packageJsonPath: p.packageJsonPath,
      isRoot: p.isRoot,
      scripts: p.scripts,
      dependencies: p.dependencies,
    })),
    rootTaskKeys: Object.keys(defs),
  };
}

/** Classify a turbo.json file within the active workspace (undefined if outside). */
function fileInfo(ws: TurboWorkspace, file: string): TurboFileInfo | undefined {
  if (samePath(path.dirname(file), ws.root)) return { isRoot: true };
  const pkg = ws.packages.find((p) => !p.isRoot && samePath(path.dirname(file), p.absPath));
  return pkg ? { isRoot: false, packageName: pkg.name } : undefined;
}

function severity(s: Severity): vscode.DiagnosticSeverity {
  switch (s) {
    case 'error':
      return vscode.DiagnosticSeverity.Error;
    case 'warning':
      return vscode.DiagnosticSeverity.Warning;
    case 'info':
      return vscode.DiagnosticSeverity.Information;
    default:
      return vscode.DiagnosticSeverity.Hint;
  }
}

function readText(file: string): string | undefined {
  const open = vscode.workspace.textDocuments.find((d) => samePath(d.uri.fsPath, file));
  if (open) return open.getText();
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** Convert an offset range in a file that may not be open to a vscode.Range. */
function rangeInText(text: string, start: number, end: number): vscode.Range {
  // Called once per diagnostic on the same text: index line starts once, then binary-search.
  if (lineIndex?.text !== text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    lineIndex = { text, starts };
  }
  const { starts } = lineIndex;
  const pos = (off: number) => {
    off = Math.min(off, text.length);
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return new vscode.Position(lo, off - starts[lo]);
  };
  return new vscode.Range(pos(start), pos(end));
}
let lineIndex: { text: string; starts: number[] } | undefined;

function scriptLocation(packageJsonPath: string, script: string): vscode.Location | undefined {
  const text = readText(packageJsonPath);
  if (!text) return undefined;
  const r = findScriptRange(text, script);
  return r ? new vscode.Location(vscode.Uri.file(packageJsonPath), rangeInText(text, r.start, r.end)) : undefined;
}

function mdEscape(s: string) {
  return s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (c) => `\\${c}`);
}

function codeSpan(s: string) {
  const t = s.length > 120 ? s.slice(0, 117) + '…' : s;
  return '`' + t.replace(/`/g, "'") + '`';
}

function definitionSummary(def: Record<string, unknown> | undefined): string {
  if (!def) return '';
  const json = JSON.stringify(def, null, 2);
  return '\n\n```json\n' + (json.length > 1200 ? json.slice(0, 1200) + '\n…' : json) + '\n```';
}

export function register(tc: TurboPilot): void {
  const ctx = tc.extension;
  const diagnostics = vscode.languages.createDiagnosticCollection('turbo');
  ctx.subscriptions.push(diagnostics);

  const current = () => (enabled() ? tc.workspace.current : undefined);

  // ---------------------------------------------------------------- diagnostics
  const analyze = (uri: vscode.Uri, text?: string) => {
    const ws = current();
    if (!ws) return diagnostics.delete(uri);
    const info = fileInfo(ws, uri.fsPath);
    const body = text ?? readText(uri.fsPath);
    if (!info || body === undefined) return diagnostics.delete(uri);
    const model = toModel(ws);
    const result = analyzeTurboJson(body, model, info).map((d) => {
      const diag = new vscode.Diagnostic(rangeInText(body, d.start, d.end), d.message, severity(d.severity));
      diag.source = SOURCE;
      diag.code = d.code;
      if (d.severity === 'info' && d.code === 'task-without-script') diag.tags = [vscode.DiagnosticTag.Unnecessary];
      return diag;
    });
    diagnostics.set(uri, result);
  };

  const analyzeWorkspace = () => {
    diagnostics.clear();
    const ws = current();
    if (!ws) return;
    const files = [ws.turboJsonPath, ...ws.packages.map((p) => p.turboJsonPath).filter((f): f is string => !!f)];
    for (const f of files) analyze(vscode.Uri.file(f));
    for (const doc of vscode.workspace.textDocuments) if (isTurboJson(doc.uri)) analyze(doc.uri, doc.getText());
  };

  const timers = new Map<string, NodeJS.Timeout>();
  const schedule = (doc: vscode.TextDocument) => {
    if (!isTurboJson(doc.uri)) return;
    const key = doc.uri.toString();
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        analyze(doc.uri, doc.getText());
      }, 300),
    );
  };

  ctx.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidChangeTextDocument((e) => schedule(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      const key = doc.uri.toString();
      clearTimeout(timers.get(key));
      timers.delete(key);
      // keep diagnostics for files the workspace knows about (re-read from disk)
      if (isTurboJson(doc.uri)) setTimeout(() => analyze(doc.uri), 50);
    }),
    tc.workspace.onDidChange(() => analyzeWorkspace()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('turboPilot.enableLanguageFeatures')) analyzeWorkspace();
    }),
    { dispose: () => timers.forEach((t) => clearTimeout(t)) },
  );
  if (tc.workspace.current) analyzeWorkspace();

  // ---------------------------------------------------------------- code actions
  ctx.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      TURBO_SELECTOR,
      {
        provideCodeActions(doc, _range, context) {
          if (!current()) return [];
          const actions: vscode.CodeAction[] = [];
          for (const d of context.diagnostics) {
            if (d.source !== SOURCE) continue;
            if (d.code === 'pipeline-key') {
              const r = pipelineKeyRange(doc.getText());
              if (r) {
                const fix = new vscode.CodeAction('Rename "pipeline" to "tasks"', vscode.CodeActionKind.QuickFix);
                fix.edit = new vscode.WorkspaceEdit();
                fix.edit.replace(doc.uri, new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end)), '"tasks"');
                fix.diagnostics = [d];
                fix.isPreferred = true;
                actions.push(fix);
              }
              const migrate = new vscode.CodeAction('Open Turborepo Migrate UI…', vscode.CodeActionKind.QuickFix);
              migrate.command = { command: 'turboPilot.migrate', title: 'Migrate' };
              migrate.diagnostics = [d];
              actions.push(migrate);
            } else if (d.code === 'self-dependency') {
              const text = doc.getText(d.range);
              const value = JSON.parse(text) as string;
              const fix = new vscode.CodeAction(`Change to "^${value}"`, vscode.CodeActionKind.QuickFix);
              fix.edit = new vscode.WorkspaceEdit();
              fix.edit.replace(doc.uri, d.range, JSON.stringify(`^${value}`));
              fix.diagnostics = [d];
              actions.push(fix);
            } else if (d.code === 'missing-extends') {
              const json = doc.getText();
              const idx = json.indexOf('{');
              if (idx >= 0 && !/"extends"\s*:/.test(json)) {
                const fix = new vscode.CodeAction('Add "extends": ["//"]', vscode.CodeActionKind.QuickFix);
                fix.edit = new vscode.WorkspaceEdit();
                fix.edit.insert(doc.uri, doc.positionAt(idx + 1), '\n  "extends": ["//"],');
                fix.diagnostics = [d];
                fix.isPreferred = true;
                actions.push(fix);
              }
            }
          }
          return actions;
        },
      },
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
  );

  // ---------------------------------------------------------------- completion
  ctx.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      TURBO_SELECTOR,
      {
        provideCompletionItems(doc, position) {
          const ws = current();
          if (!ws) return undefined;
          const info = fileInfo(ws, doc.uri.fsPath) ?? { isRoot: !doc.getText().includes('"extends"') };
          const text = doc.getText();
          const cctx = getCompletionContext(text, doc.offsetAt(position));
          if (!cctx) return undefined;
          const env = cctx.kind === 'env' ? Object.keys(process.env).sort() : [];
          const range = new vscode.Range(doc.positionAt(cctx.replaceStart), doc.positionAt(cctx.replaceEnd));
          const items = completionCandidates(cctx, toModel(ws), info, env).map((c) => {
            const item = new vscode.CompletionItem(
              { label: c.label, description: c.detail },
              c.kind === 'task'
                ? vscode.CompletionItemKind.Function
                : c.kind === 'package'
                  ? vscode.CompletionItemKind.Module
                  : c.kind === 'env'
                    ? vscode.CompletionItemKind.Variable
                    : vscode.CompletionItemKind.Value,
            );
            if (cctx.kind === 'taskKey' && !cctx.inString) {
              item.insertText = new vscode.SnippetString(`${JSON.stringify(c.value)}: {\n\t$0\n}`);
            } else {
              item.insertText = JSON.stringify(c.value);
            }
            item.filterText = JSON.stringify(c.value);
            item.range = range;
            item.sortText = c.sortText;
            if (c.documentation) item.documentation = new vscode.MarkdownString(c.documentation);
            return item;
          });
          return new vscode.CompletionList(items, false);
        },
      },
      '"',
      '^',
      '#',
      '/',
      '$',
    ),
  );

  const resolveTurboRefAt = (doc: vscode.TextDocument, position: vscode.Position) => {
    const ws = current();
    if (!ws) return undefined;
    const info = fileInfo(ws, doc.uri.fsPath);
    if (!info) return undefined;
    const text = doc.getText();
    const ref = refAtOffset(text, doc.offsetAt(position));
    return ref ? { ws, info, text, ref } : undefined;
  };

  const resolvePackageScriptAt = (doc: vscode.TextDocument, position: vscode.Position) => {
    const ws = current();
    if (!ws) return undefined;
    const script = scriptAtOffset(doc.getText(), doc.offsetAt(position));
    if (!script) return undefined;
    const pkg = ws.packages.find((p) => samePath(p.packageJsonPath, doc.uri.fsPath));
    return pkg ? { ws, script, pkg } : undefined;
  };

  // ---------------------------------------------------------------- hover
  ctx.subscriptions.push(
    vscode.languages.registerHoverProvider(TURBO_SELECTOR, {
      provideHover(doc, position) {
        const hit = resolveTurboRefAt(doc, position);
        if (!hit) return undefined;
        const { ws, info, text, ref } = hit;
        const model = toModel(ws);
        const md = new vscode.MarkdownString(undefined, true);
        md.isTrusted = false;
        md.appendMarkdown(`**${mdEscape(ref.value)}** — ${describeRef(ref)}\n\n`);
        if (ref.kind !== 'extends') {
          const targets = resolveRefTargets(model, ref, info);
          const parsed = parseTaskRef(ref.value);
          if (targets.length) {
            md.appendMarkdown(`${ref.kind === 'key' ? 'Applies to' : 'Targets'} ${targets.length} package${targets.length === 1 ? '' : 's'}:\n\n`);
            for (const t of targets.slice(0, 15)) {
              const name = t.pkg.isRoot ? ROOT_PACKAGE : t.pkg.name;
              md.appendMarkdown(`- \`${name}\`: ${codeSpan(t.command ?? '')}\n`);
            }
            if (targets.length > 15) md.appendMarkdown(`- … and ${targets.length - 15} more\n`);
          } else if (!parsed.legacyEnv) {
            md.appendMarkdown(`_No package has a \`${parsed.task}\` script._`);
          }
          if (ref.kind !== 'key' && info.isRoot) {
            const key = parsed.pkg !== undefined ? `${parsed.pkg}#${parsed.task}` : parsed.task;
            const def = taskDefinition(text, key) ?? (parsed.pkg && parsed.pkg !== ROOT_PACKAGE ? taskDefinition(text, parsed.task) : undefined);
            if (def) md.appendMarkdown(`\n\nturbo.json definition:${definitionSummary(def)}`);
          }
        }
        return new vscode.Hover(md, new vscode.Range(doc.positionAt(ref.start), doc.positionAt(ref.end)));
      },
    }),
    vscode.languages.registerHoverProvider(PACKAGE_SELECTOR, {
      provideHover(doc, position) {
        const hit = resolvePackageScriptAt(doc, position);
        if (!hit) return undefined;
        const { ws, script, pkg } = hit;
        const md = new vscode.MarkdownString();
        const located = locateTurboDefinition(ws, pkg.name, script.name, pkg.turboJsonPath);
        if (!located.length) {
          md.appendMarkdown(`**${mdEscape(script.name)}** is not configured in turbo.json.\n\n`);
          md.appendMarkdown(
            pkg.isRoot
              ? `Add a \`"//#${script.name}"\` task to turbo.json to run it with \`turbo run\`.`
              : `\`turbo run ${script.name}\` will not run this script until a \`"${script.name}"\` task is added to turbo.json.`,
          );
        } else {
          for (const l of located) {
            const where = path.relative(ws.root, l.file).split(path.sep).join('/') || 'turbo.json';
            md.appendMarkdown(`**turbo task** \`${l.key}\` in \`${where}\`${definitionSummary(l.definition)}\n\n`);
          }
          const dependsOn = (located[0].definition?.dependsOn as string[] | undefined) ?? [];
          if (dependsOn.length) {
            md.appendMarkdown('Before it runs:\n\n');
            for (const dep of dependsOn) md.appendMarkdown(`- \`${dep}\`: ${describeRef({ kind: 'dependsOn', value: dep, start: 0, end: 0 }).replace(/^Must complete first: /, '')}\n`);
          }
        }
        return new vscode.Hover(md, new vscode.Range(doc.positionAt(script.start), doc.positionAt(script.end)));
      },
    }),
  );

  // ---------------------------------------------------------------- definition
  ctx.subscriptions.push(
    vscode.languages.registerDefinitionProvider(TURBO_SELECTOR, {
      provideDefinition(doc, position) {
        const hit = resolveTurboRefAt(doc, position);
        if (!hit) return undefined;
        const { ws, info, text, ref } = hit;
        const origin = new vscode.Range(doc.positionAt(ref.start), doc.positionAt(ref.end));
        if (ref.kind === 'extends') {
          if (ref.value !== ROOT_PACKAGE) return undefined;
          return [{ originSelectionRange: origin, targetUri: vscode.Uri.file(ws.turboJsonPath), targetRange: new vscode.Range(0, 0, 0, 0) }];
        }
        const links: vscode.LocationLink[] = [];
        for (const t of resolveRefTargets(toModel(ws), ref, info)) {
          const loc = scriptLocation(t.pkg.packageJsonPath, t.script);
          if (loc) links.push({ originSelectionRange: origin, targetUri: loc.uri, targetRange: loc.range, targetSelectionRange: loc.range });
        }
        // dependsOn "pkg#task" / "task" → also the turbo.json definition key when it exists
        if (ref.kind !== 'key') {
          const parsed = parseTaskRef(ref.value);
          const key = parsed.pkg !== undefined ? `${parsed.pkg}#${parsed.task}` : parsed.task;
          const r = findTaskKeyRange(text, key);
          if (r) {
            const range = new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end));
            links.unshift({ originSelectionRange: origin, targetUri: doc.uri, targetRange: range, targetSelectionRange: range });
          }
        }
        return links;
      },
    }),
    vscode.languages.registerDefinitionProvider(PACKAGE_SELECTOR, {
      provideDefinition(doc, position) {
        const hit = resolvePackageScriptAt(doc, position);
        if (!hit) return undefined;
        const { ws, script, pkg } = hit;
        const origin = new vscode.Range(doc.positionAt(script.start), doc.positionAt(script.end));
        return locateTurboDefinition(ws, pkg.name, script.name, pkg.turboJsonPath).map((l) => ({
          originSelectionRange: origin,
          targetUri: vscode.Uri.file(l.file),
          targetRange: l.range,
          targetSelectionRange: l.range,
        }));
      },
    }),
  );

  // ---------------------------------------------------------------- document links
  ctx.subscriptions.push(
    vscode.languages.registerDocumentLinkProvider(TURBO_SELECTOR, {
      provideDocumentLinks(doc) {
        const ws = current();
        if (!ws) return [];
        const info = fileInfo(ws, doc.uri.fsPath);
        if (!info) return [];
        const model = toModel(ws);
        const links: vscode.DocumentLink[] = [];
        for (const ref of collectTaskRefs(doc.getText())) {
          // Only unambiguous refs get a link (one target): "pkg#task" entries and "extends": ["//"].
          const range = new vscode.Range(doc.positionAt(ref.start + 1), doc.positionAt(ref.end - 1));
          if (ref.kind === 'extends' && ref.value === ROOT_PACKAGE && !info.isRoot) {
            const link = new vscode.DocumentLink(range, vscode.Uri.file(ws.turboJsonPath));
            link.tooltip = 'Open root turbo.json';
            links.push(link);
            continue;
          }
          if (ref.kind === 'extends' || parseTaskRef(ref.value).pkg === undefined) continue;
          const [target] = resolveRefTargets(model, ref, info);
          if (!target) continue;
          const loc = scriptLocation(target.pkg.packageJsonPath, target.script);
          if (!loc) continue;
          const uri = vscode.Uri.file(target.pkg.packageJsonPath).with({ fragment: `L${loc.range.start.line + 1},${loc.range.start.character + 1}` });
          const link = new vscode.DocumentLink(range, uri);
          link.tooltip = `Open "${target.script}" script in ${target.pkg.isRoot ? 'root' : target.pkg.name} package.json`;
          links.push(link);
        }
        return links;
      },
    }),
  );
}

interface TurboDefinitionLocation {
  file: string;
  key: string;
  range: vscode.Range;
  definition?: Record<string, unknown>;
}

/** turbo.json keys that configure `script` for `pkgName` (package config first, then pkg#task, then task). */
function locateTurboDefinition(ws: TurboWorkspace, pkgName: string, script: string, pkgTurboJson?: string): TurboDefinitionLocation[] {
  const out: TurboDefinitionLocation[] = [];
  const push = (file: string, key: string) => {
    const text = readText(file);
    if (!text) return;
    const r = findTaskKeyRange(text, key);
    if (r) out.push({ file, key, range: rangeInText(text, r.start, r.end), definition: taskDefinition(text, key) });
  };
  if (pkgTurboJson) push(pkgTurboJson, script);
  push(ws.turboJsonPath, `${pkgName}#${script}`);
  if (pkgName !== ROOT_PACKAGE && !out.some((o) => o.file === ws.turboJsonPath)) push(ws.turboJsonPath, script);
  return out;
}

import * as vscode from 'vscode';

export const READONLY_SCHEME = 'turbo-console';

/**
 * Read-only virtual documents (cleaned task logs, `turbo info` output, …).
 * Content is kept in memory keyed by URI and can be updated in place.
 */
class ReadonlyDocProvider implements vscode.TextDocumentContentProvider {
  private readonly contents = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '';
  }

  set(uri: vscode.Uri, content: string) {
    this.contents.set(uri.toString(), content);
    this.emitter.fire(uri);
  }
}

let provider: ReadonlyDocProvider | undefined;

export function registerReadonlyDocs(context: vscode.ExtensionContext) {
  if (provider) return;
  provider = new ReadonlyDocProvider();
  context.subscriptions.push(vscode.workspace.registerTextDocumentContentProvider(READONLY_SCHEME, provider));
}

/**
 * Show `content` in a read-only editor tab titled `title` (the last path segment of the URI).
 * @param key distinguishes documents with the same title
 */
export async function showReadonlyDocument(
  title: string,
  content: string,
  opts: { key?: string; language?: string; preview?: boolean; viewColumn?: vscode.ViewColumn } = {},
): Promise<vscode.TextEditor | undefined> {
  if (!provider) throw new Error('Read-only document provider not registered');
  const safeTitle = title.replace(/[\\/?#]/g, '_');
  const uri = vscode.Uri.from({ scheme: READONLY_SCHEME, path: `/${safeTitle}`, query: opts.key ? `k=${encodeURIComponent(opts.key)}` : '' });
  provider.set(uri, content);
  let doc = await vscode.workspace.openTextDocument(uri);
  if (opts.language && doc.languageId !== opts.language) {
    try {
      doc = await vscode.languages.setTextDocumentLanguage(doc, opts.language);
    } catch {
      /* language not available */
    }
  }
  return vscode.window.showTextDocument(doc, { preview: opts.preview ?? true, viewColumn: opts.viewColumn });
}

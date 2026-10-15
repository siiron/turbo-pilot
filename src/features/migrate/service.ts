import * as vscode from 'vscode';
import fs from 'node:fs';
import path from 'node:path';
import type { TurboConsole } from '../../core/context';
import { CodemodInfo, FALLBACK_CODEMODS, mergeCatalog, TurboVersions } from './codemodCatalog';
import { CodemodToolkit, fetchTurboVersions } from './codemodToolkit';

export const PREVIEW_SCHEME = 'turbo-migrate';

/** Virtual documents holding codemod "before/after" contents for the diff editor. */
export class PreviewContentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly contents = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  /** Store content and return its uri: turbo-migrate:/<bucket>/<relPath> (keeps the file name for language detection). */
  put(bucket: string, relPath: string, content: string): vscode.Uri {
    const uri = vscode.Uri.from({ scheme: PREVIEW_SCHEME, path: `/${encodeURIComponent(bucket)}/${relPath}` });
    this.contents.set(uri.toString(), content);
    this.emitter.fire(uri);
    return uri;
  }

  has(uri: vscode.Uri) {
    return this.contents.has(uri.toString());
  }

  clearBucket(prefix: string) {
    const p = `/${encodeURIComponent(prefix)}`;
    for (const key of [...this.contents.keys()]) {
      if (vscode.Uri.parse(key).path.startsWith(p)) this.contents.delete(key);
    }
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.toString()) ?? '// Preview expired: run the dry run again from the Migrate panel.\n';
  }

  dispose() {
    this.emitter.dispose();
    this.contents.clear();
  }
}

export interface CatalogResult {
  source: 'live' | 'fallback';
  version?: string;
  transforms: CodemodInfo[];
  error?: string;
}

/** Shared state for the migrate feature: codemod toolkit, catalog, registry cache, previews. */
export class MigrateService implements vscode.Disposable {
  readonly toolkit: CodemodToolkit;
  readonly previews = new PreviewContentProvider();
  private catalogPromise: Promise<CatalogResult> | undefined;
  private versionsCache: { at: number; value: Promise<TurboVersions> } | undefined;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(readonly tc: TurboConsole) {
    const storageDir = tc.extension.globalStorageUri.fsPath;
    fs.mkdirSync(storageDir, { recursive: true });
    this.toolkit = new CodemodToolkit({ storageDir, log: (m) => tc.log.info(m) });
    this.disposables.push(this.previews, vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, this.previews));
  }

  /** Codemod catalog: live metadata from the installed @turbo/codemod, else the bundled table. */
  catalog(force = false): Promise<CatalogResult> {
    if (force || !this.catalogPromise) {
      this.catalogPromise = this.toolkit
        .list()
        .then((r): CatalogResult => ({ source: 'live', version: r.version, transforms: mergeCatalog(r.transforms) }))
        .catch((e): CatalogResult => {
          this.tc.log.warn(`Using bundled codemod metadata: ${e instanceof Error ? e.message : e}`);
          this.catalogPromise = undefined;
          return { source: 'fallback', transforms: mergeCatalog(undefined, FALLBACK_CODEMODS), error: String(e instanceof Error ? e.message : e) };
        });
    }
    return this.catalogPromise;
  }

  /** turbo versions from npm (cached for 10 minutes; failures are not cached). */
  versions(cwd: string, force = false): Promise<TurboVersions> {
    if (!force && this.versionsCache && Date.now() - this.versionsCache.at < 10 * 60_000) return this.versionsCache.value;
    const value = fetchTurboVersions(cwd);
    this.versionsCache = { at: Date.now(), value };
    value.catch(() => (this.versionsCache = undefined));
    return value;
  }

  /** Open a diff between `left` (file on disk or virtual) and virtual `right`. */
  async openDiff(root: string, relPath: string, right: { bucket: string; content: string }, left?: { bucket: string; content: string | undefined }, title?: string) {
    const rightUri = this.previews.put(right.bucket, relPath, right.content);
    let leftUri: vscode.Uri;
    if (left) leftUri = this.previews.put(left.bucket, relPath, left.content ?? '');
    else {
      const abs = path.join(root, relPath);
      leftUri = fs.existsSync(abs) ? vscode.Uri.file(abs) : this.previews.put(`${right.bucket}-empty`, relPath, '');
    }
    await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, title ?? `${relPath} (current ↔ after codemods)`, { preview: true });
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}

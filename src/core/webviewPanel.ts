import * as vscode from 'vscode';
import crypto from 'node:crypto';

/**
 * Host side of a webview panel whose UI is bundled from src/webviews/<entry>/main.ts.
 *
 * Message protocol (both directions): plain JSON objects with a `type` string.
 * The webview always sends `{ type: 'ready' }` once loaded (see src/webviews/shared/vscode.ts);
 * `onReady` callbacks run then, so post initial state from there.
 */
export interface WebviewPanelOptions {
  /** Unique view type, e.g. "turboPilot.migrate". */
  viewType: string;
  title: string;
  /** Bundle name: src/webviews/<entry>/main.ts */
  entry: string;
  column?: vscode.ViewColumn;
  /** Reuse an existing panel with the same `viewType` + `key` instead of opening another one. */
  key?: string;
  /** Codicon name for the tab icon (e.g. "arrow-up"); rendered via a light/dark svg in media/ if available. */
  iconPath?: vscode.Uri | { light: vscode.Uri; dark: vscode.Uri };
  /** Initial state injected as `window.__INITIAL_STATE__` (available synchronously in the webview). */
  initialState?: unknown;
  /**
   * Keep the webview's renderer alive while its tab is hidden (default true). Panels that can
   * rebuild from their `onReady` callbacks + `vscode.getState` should pass false: each retained
   * hidden panel costs a full renderer process.
   */
  retainContextWhenHidden?: boolean;
}

export class TurboWebviewPanel<In extends { type: string } = any, Out extends { type: string } = any> implements vscode.Disposable {
  private static readonly open = new Map<string, TurboWebviewPanel>();

  readonly panel: vscode.WebviewPanel;
  private readonly readyCallbacks: Array<() => void> = [];
  private readonly messageHandlers: Array<(msg: In) => void | Promise<void>> = [];
  private readonly disposeHandlers: Array<() => void> = [];
  private isReady = false;
  private disposed = false;
  private queue: Out[] = [];
  private readonly retain: boolean;
  /** Work deferred until the panel is visible again (latest per key wins). */
  private readonly whenVisible = new Map<string, () => void>();

  /** Create a panel or reveal the existing one with the same viewType/key. Returns [panel, created]. */
  static createOrShow<I extends { type: string }, O extends { type: string }>(
    extensionUri: vscode.Uri,
    opts: WebviewPanelOptions,
  ): [TurboWebviewPanel<I, O>, boolean] {
    const id = `${opts.viewType}::${opts.key ?? ''}`;
    const existing = TurboWebviewPanel.open.get(id);
    if (existing) {
      existing.panel.reveal(opts.column);
      return [existing as TurboWebviewPanel<I, O>, false];
    }
    const p = new TurboWebviewPanel<I, O>(extensionUri, opts);
    TurboWebviewPanel.open.set(id, p);
    p.onDispose(() => TurboWebviewPanel.open.delete(id));
    return [p, true];
  }

  private constructor(
    private readonly extensionUri: vscode.Uri,
    opts: WebviewPanelOptions,
  ) {
    this.retain = opts.retainContextWhenHidden ?? true;
    this.panel = vscode.window.createWebviewPanel(opts.viewType, opts.title, opts.column ?? vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: this.retain,
      enableFindWidget: true,
      localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist'), vscode.Uri.joinPath(extensionUri, 'media')],
    });
    if (opts.iconPath) this.panel.iconPath = opts.iconPath;
    this.panel.webview.html = this.html(opts.entry, opts.title, opts.initialState);
    this.panel.webview.onDidReceiveMessage(async (msg: any) => {
      if (msg?.type === 'ready') {
        this.isReady = true;
        this.readyCallbacks.forEach((cb) => cb());
        const q = this.queue;
        this.queue = [];
        q.forEach((m) => this.panel.webview.postMessage(m).then(undefined, () => undefined));
        return;
      }
      if (msg?.type === 'openExternal' && typeof msg.url === 'string') {
        void vscode.env.openExternal(vscode.Uri.parse(msg.url));
        return;
      }
      if (msg?.type === 'executeCommand' && typeof msg.command === 'string') {
        void vscode.commands.executeCommand(msg.command, ...(msg.args ?? []));
        return;
      }
      if (msg?.type === 'openFile' && typeof msg.path === 'string') {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(msg.path));
        const editor = await vscode.window.showTextDocument(doc, { preview: false, viewColumn: vscode.ViewColumn.One });
        if (typeof msg.line === 'number') {
          const pos = new vscode.Position(Math.max(0, msg.line), 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        }
        return;
      }
      for (const h of this.messageHandlers) {
        try {
          await h(msg as In);
        } catch (e) {
          void vscode.window.showErrorMessage(`Turbo Pilot: ${e instanceof Error ? e.message : e}`);
        }
      }
    });
    this.panel.onDidChangeViewState(() => {
      if (!this.panel.visible) {
        // A non-retained webview is torn down when hidden and reloads (sending 'ready') when shown.
        if (!this.retain) {
          this.isReady = false;
          this.queue = [];
        }
        return;
      }
      const pending = [...this.whenVisible.values()];
      this.whenVisible.clear();
      pending.forEach((fn) => fn());
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      this.whenVisible.clear();
      this.disposeHandlers.forEach((h) => h());
    });
  }

  /** Called when the webview script has loaded (and again after a webview reload). */
  onReady(cb: () => void) {
    this.readyCallbacks.push(cb);
    if (this.isReady) cb();
  }

  onMessage(handler: (msg: In) => void | Promise<void>) {
    this.messageHandlers.push(handler);
  }

  onDispose(handler: () => void) {
    this.disposeHandlers.push(handler);
  }

  get visible(): boolean {
    return !this.disposed && this.panel.visible;
  }

  /**
   * Run `fn` now if the panel is visible, otherwise once it becomes visible again. Repeated calls
   * with the same key while hidden keep only the latest, so hidden panels don't redo work per change.
   */
  runWhenVisible(key: string, fn: () => void) {
    if (this.disposed) return;
    if (this.panel.visible) fn();
    else this.whenVisible.set(key, fn);
  }

  /** Post a message; queued until the webview is ready. */
  post(msg: Out) {
    if (this.disposed) return;
    if (this.isReady) this.panel.webview.postMessage(msg).then(undefined, () => undefined);
    // Hidden non-retained webviews rebuild everything from onReady when shown again.
    else if (this.retain || this.panel.visible) this.queue.push(msg);
  }

  set title(t: string) {
    this.panel.title = t;
  }

  reveal() {
    this.panel.reveal();
  }

  dispose() {
    this.panel.dispose();
  }

  private html(entry: string, title: string, initialState: unknown): string {
    const webview = this.panel.webview;
    const nonce = crypto.randomBytes(16).toString('base64');
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webviews', `${entry}.js`));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'webviews', `${entry}.css`));
    const codicons = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'dist', 'codicons', 'codicon.css'));
    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} https: data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
    ].join('; ');
    const state = JSON.stringify(initialState ?? null).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${codicons}" id="vscode-codicon-stylesheet">
<link rel="stylesheet" href="${style}">
<title>${title}</title>
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}">window.__INITIAL_STATE__ = ${state};</script>
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }
}

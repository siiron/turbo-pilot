import * as vscode from 'vscode';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config, TurboPilot } from '../../core/context';
import { readJsonc } from '../../core/workspaceLoader';

/**
 * AI integration (NX Console's "Nx MCP" equivalent): a stdio MCP server (dist/mcp.js)
 * exposing Turborepo tools. Registered automatically in VS Code (>= 1.101, MCP provider API)
 * and installable into Cursor's .cursor/mcp.json.
 */
export function register(tc: TurboPilot): void {
  const ctx = tc.extension;

  /** Copy the server to a stable location so external configs survive extension updates. */
  const stableServerPath = (): string => {
    const src = vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'mcp.js').fsPath;
    const dir = ctx.globalStorageUri.fsPath;
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, 'turbo-mcp.js');
    try {
      fs.copyFileSync(src, dest);
    } catch (e) {
      tc.log.error(e);
      return src;
    }
    return dest;
  };

  const lm = (vscode as any).lm;
  const McpStdio = (vscode as any).McpStdioServerDefinition;
  if (lm?.registerMcpServerDefinitionProvider && McpStdio) {
    const changed = new vscode.EventEmitter<void>();
    const mcpKey = (root: string | undefined) => JSON.stringify([root ?? '', config('turboPath', '')]);
    let lastKey = mcpKey(tc.workspace.current?.root);
    ctx.subscriptions.push(
      changed,
      // Only when the server's command line would change; a refire can restart the MCP server.
      tc.workspace.onDidChange((ws) => {
        const key = mcpKey(ws?.root);
        if (key !== lastKey) {
          lastKey = key;
          changed.fire();
        }
      }),
      lm.registerMcpServerDefinitionProvider('turboPilot.mcp', {
        onDidChangeMcpServerDefinitions: changed.event,
        provideMcpServerDefinitions: async () => {
          const ws = tc.workspace.current;
          if (!ws) return [];
          const args = [vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'mcp.js').fsPath, '--root', ws.root];
          const turboPath = config('turboPath', '');
          if (turboPath) args.push('--turbo', turboPath);
          return [new McpStdio('Turbo Pilot', process.execPath, args, { ELECTRON_RUN_AS_NODE: '1' }, '0.1.0')];
        },
      }),
    );
  }

  ctx.subscriptions.push(
    vscode.commands.registerCommand('turboPilot.configureCursorMcp', async () => {
      const ws = await tc.workspace.require();
      if (!ws) return;
      const target = await vscode.window.showQuickPick(
        [
          { label: 'This repository', description: path.join(ws.root, '.cursor', 'mcp.json'), file: path.join(ws.root, '.cursor', 'mcp.json') },
          {
            label: 'Global (all projects)',
            description: path.join(os.homedir(), '.cursor', 'mcp.json'),
            file: path.join(os.homedir(), '.cursor', 'mcp.json'),
          },
        ],
        { placeHolder: 'Where should the Turbo Pilot MCP server be configured?' },
      );
      if (!target) return;
      const existing = (fs.existsSync(target.file) && readJsonc(target.file)) || {};
      existing.mcpServers ??= {};
      existing.mcpServers['turbo-pilot'] = {
        command: 'node',
        args: [stableServerPath(), '--root', ws.root],
      };
      fs.mkdirSync(path.dirname(target.file), { recursive: true });
      fs.writeFileSync(target.file, JSON.stringify(existing, null, 2) + '\n');
      const open = await vscode.window.showInformationMessage(
        `Turbo Pilot MCP server added to ${target.file}. Enable it in Cursor Settings → MCP.`,
        'Open file',
      );
      if (open) await vscode.window.showTextDocument(vscode.Uri.file(target.file));
    }),
  );
}

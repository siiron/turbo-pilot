import * as vscode from 'vscode';
import type { TurboPilot } from '../../core/context';
import type { TurboWorkspace } from '../../core/types';

export const EXTENSION_ID = 'siiron.turbo-pilot';

const DOC_LINKS: Array<{ label: string; url: string; icon: string }> = [
  { label: 'Turborepo Documentation', url: 'https://turborepo.com/docs', icon: 'book' },
  { label: 'turbo.json Reference', url: 'https://turborepo.com/docs/reference/configuration', icon: 'json' },
  { label: 'CLI Reference', url: 'https://turborepo.com/docs/reference', icon: 'terminal' },
  { label: 'Running Tasks', url: 'https://turborepo.com/docs/crafting-your-repository/running-tasks', icon: 'play' },
  { label: 'Caching', url: 'https://turborepo.com/docs/crafting-your-repository/caching', icon: 'database' },
  { label: 'Remote Caching', url: 'https://turborepo.com/docs/core-concepts/remote-caching', icon: 'cloud' },
  { label: 'Code Generators', url: 'https://turborepo.com/docs/guides/generating-code', icon: 'sparkle' },
  { label: 'Codemods & Upgrading', url: 'https://turborepo.com/docs/reference/turbo-codemod', icon: 'arrow-up' },
  { label: 'Turborepo on GitHub', url: 'https://github.com/vercel/turborepo', icon: 'github' },
];

type Node =
  | { kind: 'section'; id: 'about' | 'docs' | 'feedback' }
  | { kind: 'item'; id: string; label: string; description?: string; tooltip?: string; icon: string; command?: vscode.Command };

export class HelpProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private turboVersion: { root: string; version?: string; error?: boolean; at: number } | undefined;
  private loading: Promise<void> | undefined;

  constructor(private readonly tc: TurboPilot) {}

  /**
   * Re-check the version only when the root changed, or retry a failure after a minute
   * (resolving turbo can mean an `npx` download on every workspace change otherwise).
   */
  refresh() {
    const v = this.turboVersion;
    if (v && (v.root !== this.tc.workspace.current?.root || (v.error && Date.now() - v.at > 60_000))) this.turboVersion = undefined;
    this.emitter.fire();
  }

  dispose() {
    this.emitter.dispose();
  }

  private loadVersion() {
    const ws = this.tc.workspace.current;
    if (!ws || this.loading) return;
    this.loading = this.tc.cli
      .version(ws.root, ws.packageManager)
      .then((v) => {
        this.turboVersion = { root: ws.root, version: v, error: !v, at: Date.now() };
      })
      .catch(() => {
        this.turboVersion = { root: ws.root, error: true, at: Date.now() };
      })
      .finally(() => {
        this.loading = undefined;
        this.emitter.fire();
      });
  }

  getChildren(node?: Node): Node[] {
    if (!node) return [{ kind: 'section', id: 'about' }, { kind: 'section', id: 'docs' }, { kind: 'section', id: 'feedback' }];
    if (node.kind !== 'section') return [];
    if (node.id === 'about') return this.aboutChildren();
    if (node.id === 'docs') return docsChildren();
    return feedbackChildren();
  }

  private aboutChildren(): Node[] {
    const ws = this.tc.workspace.current;
    if (ws && !this.turboVersion) this.loadVersion();
    const ext = this.tc.extension.extension.packageJSON?.version as string | undefined;
    return [this.turboAboutItem(ws), extensionAboutItem(ext)];
  }

  private turboAboutItem(ws: TurboWorkspace | undefined): Node {
    const tv = this.turboVersion;
    return {
      kind: 'item',
      id: 'about:turbo',
      label: 'Turborepo',
      description: turboVersionDescription(ws, tv),
      tooltip: turboVersionTooltip(ws, tv),
      icon: turboVersionIcon(ws, tv),
      command: ws ? { command: 'turboPilot.info', title: 'Turbo Info' } : undefined,
    };
  }

  getTreeItem(node: Node): vscode.TreeItem {
    if (node.kind === 'section') {
      const labels = { about: 'About', docs: 'Documentation', feedback: 'Settings & Feedback' } as const;
      const icons = { about: 'info', docs: 'book', feedback: 'feedback' } as const;
      const item = new vscode.TreeItem(labels[node.id], vscode.TreeItemCollapsibleState.Expanded);
      item.id = `help:${node.id}`;
      item.iconPath = new vscode.ThemeIcon(icons[node.id]);
      return item;
    }
    const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
    item.id = node.id;
    item.description = node.description;
    item.tooltip = node.tooltip;
    item.iconPath = new vscode.ThemeIcon(node.icon);
    item.command = node.command;
    return item;
  }
}

function turboVersionDescription(ws: TurboWorkspace | undefined, tv: { version?: string } | undefined): string {
  if (!ws) return 'no workspace';
  if (!tv) return 'checking…';
  return tv.version ?? 'not installed';
}

function turboVersionTooltip(ws: TurboWorkspace | undefined, tv: { version?: string } | undefined): string {
  if (!ws) return 'No Turborepo workspace detected';
  const range = ws.turboVersionRange ? ` (package.json: ${ws.turboVersionRange})` : '';
  return `turbo ${tv?.version ?? '?'}${range}\nClick for \`turbo info\`.`;
}

function turboVersionIcon(ws: TurboWorkspace | undefined, tv: { error?: boolean } | undefined): string {
  if (!ws || tv?.error) return 'warning';
  if (!tv) return 'loading~spin';
  return 'versions';
}

function extensionAboutItem(ext: string | undefined): Node {
  return {
    kind: 'item',
    id: 'about:ext',
    label: 'Turbo Pilot',
    description: ext ? `v${ext}` : undefined,
    tooltip: 'Open the extension page',
    icon: 'extensions',
    command: { command: 'extension.open', title: 'Open extension', arguments: [EXTENSION_ID] },
  };
}

function docsChildren(): Node[] {
  return DOC_LINKS.map((d) => ({
    kind: 'item' as const,
    id: `docs:${d.url}`,
    label: d.label,
    tooltip: d.url,
    icon: d.icon,
    command: { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.parse(d.url)] },
  }));
}

function feedbackChildren(): Node[] {
  return [
    {
      kind: 'item',
      id: 'fb:settings',
      label: 'Extension Settings',
      icon: 'settings-gear',
      command: { command: 'workbench.action.openSettings', title: 'Settings', arguments: [`@ext:${EXTENSION_ID}`] },
    },
    {
      kind: 'item',
      id: 'fb:output',
      label: 'Show Output Log',
      icon: 'output',
      command: { command: 'turboPilot.showOutput', title: 'Show Output' },
    },
    {
      kind: 'item',
      id: 'fb:issue',
      label: 'Report an Issue',
      icon: 'report',
      command: { command: 'turboPilot.help.reportIssue', title: 'Report Issue' },
    },
    {
      kind: 'item',
      id: 'fb:shortcuts',
      label: 'All Turbo Commands',
      tooltip: 'Show all Turbo Pilot commands in the Command Palette',
      icon: 'list-selection',
      command: { command: 'workbench.action.quickOpen', title: 'Commands', arguments: ['>Turbo: '] },
    },
  ];
}

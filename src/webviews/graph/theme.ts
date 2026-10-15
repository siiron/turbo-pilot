// Resolves VS Code theme variables to concrete colors for the cytoscape canvas.
import type cytoscape from 'cytoscape';

export interface GraphTheme {
  bg: string;
  fg: string;
  muted: string;
  nodeBg: string;
  border: string;
  focus: string;
  app: string;
  pkg: string;
  root: string;
  affected: string;
  hit: string;
  miss: string;
  nocache: string;
  edge: string;
  fontFamily: string;
  fontSize: number;
}

let probe: HTMLElement | undefined;

/** Resolve a CSS color expression (may contain var()) to rgb()/rgba(). */
function resolve(expr: string): string {
  if (!probe) {
    probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
  }
  probe.style.color = '';
  probe.style.color = expr;
  return getComputedStyle(probe).color || 'rgb(128, 128, 128)';
}

const v = (name: string, fallback: string) => resolve(`var(${name}, ${fallback})`);

export function readTheme(): GraphTheme {
  const cs = getComputedStyle(document.body);
  const size = parseFloat(cs.getPropertyValue('--vscode-font-size')) || 13;
  return {
    bg: v('--vscode-editor-background', '#1e1e1e'),
    fg: v('--vscode-editor-foreground', 'var(--vscode-foreground, #cccccc)'),
    muted: v('--vscode-descriptionForeground', '#999999'),
    nodeBg: v('--vscode-editorWidget-background', '#252526'),
    border: v('--vscode-editorWidget-border', 'var(--vscode-panel-border, #555555)'),
    focus: v('--vscode-focusBorder', '#007fd4'),
    app: v('--vscode-charts-blue', '#3794ff'),
    pkg: v('--vscode-charts-purple', '#b180d7'),
    root: v('--vscode-charts-yellow', '#cca700'),
    affected: v('--vscode-charts-orange', '#d18616'),
    hit: v('--vscode-testing-iconPassed', 'var(--vscode-charts-green, #89d185)'),
    miss: v('--vscode-charts-orange', '#d18616'),
    nocache: v('--vscode-disabledForeground', '#888888'),
    edge: v('--vscode-editorLineNumber-foreground', 'var(--vscode-descriptionForeground, #858585)'),
    fontFamily: cs.getPropertyValue('--vscode-font-family').trim() || 'sans-serif',
    fontSize: Math.max(11, Math.min(14, size - 1)),
  };
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

export function measureText(theme: GraphTheme, text: string, bold = false): number {
  if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return text.length * theme.fontSize * 0.6;
  measureCtx.font = `${bold ? '600 ' : ''}${theme.fontSize}px ${theme.fontFamily}`;
  return measureCtx.measureText(text).width;
}

export function graphStyle(t: GraphTheme): cytoscape.StylesheetJson {
  return [
    {
      selector: 'node',
      style: {
        shape: 'round-rectangle',
        width: 'data(w)',
        height: 32,
        'background-color': t.nodeBg,
        'border-width': 1.5,
        'border-color': t.border,
        label: 'data(label)',
        color: t.fg,
        'font-family': t.fontFamily,
        'font-size': t.fontSize,
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'line-height': 1.35,
        'transition-property': 'opacity, border-color, background-color',
        'transition-duration': 120,
      },
    },
    { selector: 'node.app', style: { 'border-color': t.app, 'background-color': t.app, 'background-opacity': 0.14, 'border-width': 2 } },
    { selector: 'node.package', style: { 'border-color': t.pkg, 'background-color': t.pkg, 'background-opacity': 0.1 } },
    { selector: 'node.root', style: { 'border-color': t.root, 'background-color': t.root, 'background-opacity': 0.1, 'border-style': 'dashed' } },
    { selector: 'node.affected', style: { 'border-color': t.affected, 'background-color': t.affected, 'background-opacity': 0.28, 'border-width': 2.5, 'font-weight': 600 } },
    {
      selector: 'node.folder',
      style: {
        shape: 'round-rectangle',
        'background-color': t.fg,
        'background-opacity': 0.03,
        'border-width': 1,
        'border-style': 'dashed',
        'border-color': t.border,
        label: 'data(label)',
        color: t.muted,
        'font-size': t.fontSize - 1,
        'text-valign': 'top',
        'text-halign': 'center',
        'text-margin-y': -4,
        padding: '18px',
      },
    },
    // Tasks
    { selector: 'node.task', style: { height: 'data(h)', 'border-width': 2, 'font-weight': 500 } },
    { selector: 'node.hit', style: { 'border-color': t.hit, 'background-color': t.hit, 'background-opacity': 0.2 } },
    { selector: 'node.miss', style: { 'border-color': t.miss, 'background-color': t.miss, 'background-opacity': 0.14 } },
    { selector: 'node.nocache', style: { 'border-color': t.nocache, 'background-color': t.nodeBg, 'background-opacity': 1 } },
    { selector: 'node.persistent', style: { 'border-style': 'dashed', 'border-width': 2.5 } },
    { selector: 'node.noscript', style: { opacity: 0.55, 'font-style': 'italic', 'border-style': 'dotted' } },
    // Edges
    {
      selector: 'edge',
      style: {
        width: 1.4,
        'curve-style': 'bezier',
        'line-color': t.edge,
        'target-arrow-color': t.edge,
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.9,
        opacity: 0.85,
        'transition-property': 'opacity, line-color, width',
        'transition-duration': 120,
      },
    },
    // States
    { selector: 'node.focused', style: { 'underlay-color': t.focus, 'underlay-opacity': 0.28, 'underlay-padding': 7, 'underlay-shape': 'round-rectangle', 'border-width': 3 } as any },
    { selector: 'node.path', style: { 'border-color': t.focus, 'border-width': 3 } },
    { selector: 'edge.path', style: { 'line-color': t.focus, 'target-arrow-color': t.focus, width: 3, opacity: 1, 'z-index': 9 } },
    { selector: '.dim', style: { opacity: 0.16 } },
    { selector: 'node.folder.dim', style: { opacity: 0.5 } },
    { selector: 'edge.hl', style: { 'line-color': t.focus, 'target-arrow-color': t.focus, width: 2.5, opacity: 1, 'z-index': 10 } },
    { selector: 'node.hl-main', style: { 'border-color': t.focus, 'border-width': 3 } },
    {
      selector: 'node.sel',
      style: { 'border-color': t.focus, 'border-width': 3.5, 'underlay-color': t.focus, 'underlay-opacity': 0.2, 'underlay-padding': 5, 'underlay-shape': 'round-rectangle' } as any,
    },
    { selector: 'node.match', style: { 'border-color': t.focus, 'border-width': 3, 'border-style': 'double' } },
    { selector: 'node:active', style: { 'overlay-opacity': 0.08, 'overlay-color': t.fg } },
  ];
}

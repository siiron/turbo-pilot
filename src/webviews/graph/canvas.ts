// Cytoscape canvas lifecycle, dagre layout, hover/selection interactions, and PNG export.
import cytoscape from 'cytoscape';
import dagre from 'cytoscape-dagre';
import { computeVisibility } from '../../features/graph/algorithms';
import { buildPackageElements, buildTaskElements, type ElementDef, structureKey } from '../../features/graph/elements';
import { affectedNames, type GraphState } from './state';
import { graphStyle, measureText } from './theme';

cytoscape.use(dagre);

export interface GraphCanvas {
  sync(forceLayout?: boolean): void;
  applySelection(): void;
  centerOn(id: string): void;
  hasNode(id: string): boolean;
  hasNodes(): boolean;
  hasElements(): boolean;
  runLayout(fit?: boolean): void;
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  resize(): void;
  updateStyle(): void;
  toPngDataUrl(): string | undefined;
}

export interface CanvasCallbacks {
  onSelect(id: string | undefined): void;
  onFocus(id: string): void;
}

export function createGraphCanvas(container: HTMLElement, state: GraphState, callbacks: CanvasCallbacks): GraphCanvas {
  const cy = cytoscape({
    container,
    style: graphStyle(state.theme),
    minZoom: 0.08,
    maxZoom: 3,
    boxSelectionEnabled: false,
    autoungrabify: false,
  });

  const measure = (label: string, bold?: boolean) => measureText(state.theme, label, bold);
  let currentKey = '';

  function currentElements(): ElementDef[] {
    const { ui, graph } = state;
    if (ui.mode === 'packages') {
      if (!graph) return [];
      const vis = computeVisibility(graph.packages, {
        hidden: ui.hidden,
        showRoot: ui.showRoot,
        focus: ui.focus,
        trace: ui.trace,
      });
      state.lastVis = vis;
      return buildPackageElements(graph, vis, {
        groupByFolder: ui.groupByFolder,
        affected: ui.showAffected ? affectedNames(state) : undefined,
        focus: ui.focus?.name,
        measure,
      });
    }
    if (state.taskGraph.status !== 'ok') return [];
    return buildTaskElements(state.taskGraph.value, { groupByPackage: ui.groupByFolder, measure });
  }

  function runLayout(fit = true) {
    const layout = cy.layout({
      name: 'dagre',
      rankDir: state.ui.direction,
      nodeSep: 28,
      rankSep: state.ui.direction === 'LR' ? 70 : 56,
      edgeSep: 12,
      fit,
      padding: 40,
      animate: false,
    } as unknown as cytoscape.LayoutOptions);
    layout.run();
    if (fit && cy.zoom() > 1.4) {
      cy.zoom(1.4);
      cy.center();
    }
  }

  function applySelection() {
    cy.nodes().removeClass('sel');
    if (state.selected) cy.getElementById(state.selected).addClass('sel');
  }

  function center() {
    return { x: container.clientWidth / 2, y: container.clientHeight / 2 };
  }

  cy.on('mouseover', 'node', (e) => {
    const n = e.target as cytoscape.NodeSingular;
    if (n.hasClass('folder')) return;
    const hood = n.closedNeighborhood();
    // One style pass for the whole graph instead of one per element.
    cy.batch(() => {
      cy.elements().not(hood).not(n.ancestors()).addClass('dim');
      hood.edges().addClass('hl');
      n.addClass('hl-main');
    });
  });
  cy.on('mouseout', 'node', () => {
    cy.batch(() => cy.elements('.dim, .hl, .hl-main').removeClass('dim hl hl-main'));
  });
  cy.on('tap', 'node', (e) => {
    const n = e.target as cytoscape.NodeSingular;
    if (!n.hasClass('folder')) callbacks.onSelect(n.id());
  });
  cy.on('dbltap', 'node', (e) => {
    const n = e.target as cytoscape.NodeSingular;
    if (state.ui.mode === 'packages' && !n.hasClass('folder')) callbacks.onFocus(n.id());
  });
  cy.on('tap', (e) => {
    if (e.target === cy) callbacks.onSelect(undefined);
  });

  new ResizeObserver(() => cy.resize()).observe(container);

  return {
    sync(forceLayout = false) {
      const els = currentElements();
      const key = structureKey(els, `${state.ui.mode}|${state.ui.direction}`);
      if (key !== currentKey || forceLayout) {
        currentKey = key;
        cy.batch(() => {
          cy.elements().remove();
          cy.add(els as cytoscape.ElementDefinition[]);
        });
        if (els.length) runLayout(true);
      } else {
        cy.batch(() => {
          for (const e of els) cy.getElementById(e.data.id).classes(e.classes ?? '');
        });
      }
      if (state.selected && cy.getElementById(state.selected).empty()) state.selected = undefined;
      applySelection();
    },
    applySelection,
    centerOn(id: string) {
      const n = cy.getElementById(id);
      if (n.nonempty()) cy.animate({ center: { eles: n }, duration: 200 });
    },
    hasNode: (id) => cy.getElementById(id).nonempty(),
    hasNodes: () => cy.nodes().nonempty(),
    hasElements: () => cy.elements().nonempty(),
    runLayout,
    zoomIn: () => cy.animate({ zoom: { level: cy.zoom() * 1.25, renderedPosition: center() }, duration: 120 }),
    zoomOut: () => cy.animate({ zoom: { level: cy.zoom() / 1.25, renderedPosition: center() }, duration: 120 }),
    fit: () => cy.animate({ fit: { eles: cy.elements(), padding: 40 }, duration: 200 }),
    resize: () => cy.resize(),
    updateStyle: () => cy.style(graphStyle(state.theme)),
    toPngDataUrl() {
      if (cy.elements().empty()) return undefined;
      return cy.png({ output: 'base64uri', full: true, scale: 2, bg: state.theme.bg, maxWidth: 8000, maxHeight: 8000 });
    },
  };
}

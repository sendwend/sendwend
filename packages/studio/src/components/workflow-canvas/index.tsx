import { Background, Controls, ReactFlow, useReactFlow, useViewportStore } from '@xyflow/react';
import { useEffect, useMemo } from 'react';
import type { WorkflowIR } from 'sendwend';
import type { NodeStats } from '../../config';
import { CARD_SIZE, type CanvasEdge, type CanvasNode, layout } from '../layout';
import { type CanvasRun, RunContext, SelectedContext } from './context';
import { edgeTypes } from './edge';
import { nodeTypes } from './node';

export type { CanvasRun, RunMarkTone } from './context';

/**
 * Read-only workflow canvas: renders IR. Structure is code-owned, so the UI
 * offers no editing.
 *
 * Rendering principle — HTML-first and pixel-exact: node cards and edge labels
 * are always HTML (fonts and line heights on tailwind's scale, and new CSS such
 * as corner-shape is available). SVG is kept only for what react-flow's
 * architecture requires — the connector paths and their endpoint markers — with
 * every parameter passed explicitly. SVG EdgeText is not used: its size follows
 * the font's bounding box and cannot be pinned to exact pixels.
 */
export interface WorkflowCanvasProps {
  ir: WorkflowIR;
  /** Node id → users currently waiting there (from the engine's stats API); no badge without it. */
  stats?: NodeStats;
  /**
   * Drives react-flow's own chrome (background dots, zoom controls). The card
   * and connector colours come from CSS variables and follow the host's theme
   * on their own; this is only for the parts react-flow paints itself. Passed
   * in rather than sniffed from the DOM, so an embedding app stays in control.
   */
  colorMode?: 'light' | 'dark';
  /** Node id to show as selected; pairs with onSelectNode for an inspector panel. */
  selectedId?: string | undefined;
  /** Node clicked, or undefined when the click landed on empty canvas. */
  onSelectNode?: (id: string | undefined) => void;
  /** A test run to draw over the graph: the path it took, lit, and the rest set back. */
  run?: CanvasRun | undefined;
  /** Bring a node into view, beside room for its details; `n` changes to ask again. */
  focus?: { id: string; n: number } | undefined;
}

/** How a test run marks a node it reached. */

export function WorkflowCanvas({
  ir,
  stats,
  colorMode = 'light',
  selectedId,
  onSelectNode,
  run,
  focus,
}: WorkflowCanvasProps) {
  const { nodes, edges: laidOut } = useMemo(() => layout(ir, stats), [ir, stats]);
  /* An edge is on the run's path when its two ends were reached one after the other. */
  const edges = useMemo(() => {
    if (run === undefined) return laidOut;
    const taken = new Set<string>();
    for (let i = 1; i < run.path.length; i++) taken.add(`${run.path[i - 1]}>${run.path[i]}`);
    const lit = laidOut.map((edge) => ({
      ...edge,
      style:
        taken.has(`${edge.source}>${edge.target}`) ||
        (run.next?.source === edge.source &&
          (run.next.label === undefined
            ? run.next.target === edge.target
            : run.next.label === edge.label))
          ? { stroke: 'var(--color-accent-text)', strokeWidth: 3 }
          : { stroke: 'var(--color-canvas-edge)' },
    }));
    /* Lit connectors last, so an untaken line never draws over one. */
    return [
      ...lit.filter((edge) => edge.style.strokeWidth === undefined),
      ...lit.filter((edge) => edge.style.strokeWidth !== undefined),
    ];
  }, [laidOut, run]);
  return (
    <SelectedContext value={selectedId}>
      <RunContext value={run}>
        <CanvasSurface
          nodes={nodes}
          edges={edges}
          colorMode={colorMode}
          focus={focus}
          {...(onSelectNode !== undefined ? { onSelectNode } : {})}
        />
      </RunContext>
    </SelectedContext>
  );
}

/**
 * Pans to a node asked for from outside the canvas (a step of a test run) and shows it at full
 * size at least, however long the flow: a zoomed-out overview stays a click on Fit View away.
 */
function FocusNode({ focus }: { focus: { id: string; n: number } | undefined }) {
  const flow = useReactFlow();
  const paneWidth = useViewportStore((state) => state.width);
  useEffect(() => {
    if (focus === undefined) return;
    const node = flow.getNode(focus.id);
    if (node === undefined) return;
    const width = node.measured?.width ?? CARD_SIZE.w;
    const height = node.measured?.height ?? CARD_SIZE.h;
    const zoom = Math.min(Math.max(flow.getZoom(), 1), (paneWidth - 48) / width);
    void flow.setCenter(node.position.x + width / 2, node.position.y + height / 2, {
      zoom,
      duration: 300,
    });
    // Only a new ask pans: `n` changes with each one
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.id, focus?.n]);
  return null;
}

function CanvasSurface({
  nodes,
  edges,
  colorMode,
  onSelectNode,
  focus,
}: {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  colorMode: 'light' | 'dark';
  onSelectNode?: (id: string | undefined) => void;
  focus?: { id: string; n: number } | undefined;
}) {
  return (
    <div style={{ width: '100%', height: '100%' }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={colorMode}
        onNodeClick={(_event, node) => onSelectNode?.(node.id)}
        onPaneClick={() => onSelectNode?.(undefined)}
        // Overrides react-flow's own dark surface, which sits between our page and card
        style={{ background: 'var(--color-canvas)' }}
        fitView
        minZoom={0.2}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        defaultEdgeOptions={{
          type: 'wf',
          style: { stroke: 'var(--color-canvas-edge)' },
        }}
      >
        {/* bgColor: in dark colorMode react-flow fills this layer #141414, over the canvas. */}
        <Background gap={16} color="var(--color-grid)" bgColor="var(--color-canvas)" />
        <Controls showInteractive={false} />
        <FocusNode focus={focus} />
      </ReactFlow>
    </div>
  );
}

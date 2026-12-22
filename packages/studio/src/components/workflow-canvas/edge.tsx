import { BaseEdge, type Edge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import type { CSSProperties } from 'react';

/** The connectors between cards: their routing, their label pills and the dots at their ends. */

/**
 * Edge label pill: 32px tall (8-grid), fully rounded, typography on tailwind's
 * text-xs (12px / 16px). Border on --color-canvas-edge like every other outline on the
 * canvas — cards, the exit pill and the connectors all draw at one weight.
 */
const edgeLabelStyle: CSSProperties = {
  position: 'absolute',
  display: 'flex',
  alignItems: 'center',
  height: 32,
  padding: '0 12px',
  borderRadius: 16,
  background: 'var(--color-card)',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'var(--color-canvas-edge)',
  fontFamily: "'Inter Variable', Inter, ui-sans-serif, system-ui, sans-serif",
  fontSize: 12,
  lineHeight: '16px',
  fontWeight: 500,
  color: 'var(--color-secondary)',
  pointerEvents: 'none',
};

type WfEdge = Edge<{ anchor?: 'source' | 'target'; lane?: number }, 'wf'>;

/* ----------------------------- Connector routing ---------------------------- */

/** One bend radius for every corner. */
const BEND = 16;
/** How far a labelled fork runs straight down before it turns. */
const FORK_STEM = 28;
/**
 * How far above its target a lane connector turns back. The layout keeps the arms' last card 72
 * above the node they rejoin at, and that arm's own connector turns halfway down: the lane
 * joins it on the same line.
 */
const LANE_REJOIN = 36;
/** Where a label pill hangs below the deciding node. */
const LABEL_DROP = 56;
const DOT_R = 3.5;
/**
 * react-flow anchors its 1px handles just outside the node box, so both ends of
 * a connector stop one pixel short of the card: the line leaves the bottom edge
 * with a visible hairline under it, and the endpoint dot floats above the top
 * edge. Growing the path by this much at each end — and placing the dot's
 * bottom at the same point — closes both seams.
 */
const HANDLE_INSET = 1;

/** Endpoint dot, sized off DOT_R so the SVG geometry and the HTML marker agree. */
const dotStyle: CSSProperties = {
  position: 'absolute',
  boxSizing: 'border-box',
  width: DOT_R * 2,
  height: DOT_R * 2,
  borderRadius: '50%',
  background: 'var(--color-card)',
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: 'var(--color-canvas-edge)',
  pointerEvents: 'none',
};
/**
 * Corner control-point factor. A circular arc's classic value is 0.552; pulling
 * it out to 0.9 squares the shoulder off, approximating the look of
 * corner-shape: superellipse. (CSS corner-shape does not apply to SVG paths, so
 * the shape is built by hand from cubic béziers.)
 */
const SQUIRCLE = 0.9;

/** A superellipse shoulder bending from (x1,y1) through the corner (cx,cy) to (x2,y2). */
function corner(x1: number, y1: number, cx: number, cy: number, x2: number, y2: number): string {
  const c1x = x1 + (cx - x1) * SQUIRCLE;
  const c1y = y1 + (cy - y1) * SQUIRCLE;
  const c2x = x2 + (cx - x2) * SQUIRCLE;
  const c2y = y2 + (cy - y2) * SQUIRCLE;
  return `C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`;
}

/** Three-segment orthogonal route (down, across, down); `splitY` is where the horizontal run sits. */
function orthogonalPath(sx: number, sy: number, tx: number, ty: number, splitY: number): string {
  const dx = tx - sx;
  if (Math.abs(dx) < 1) return `M ${sx} ${sy} L ${tx} ${ty}`;
  const dir = Math.sign(dx);
  const r = Math.max(0, Math.min(BEND, Math.abs(dx) / 2, splitY - sy, ty - splitY));
  return [
    `M ${sx} ${sy}`,
    `L ${sx} ${splitY - r}`,
    corner(sx, splitY - r, sx, splitY, sx + dir * r, splitY),
    `L ${tx - dir * r} ${splitY}`,
    corner(tx - dir * r, splitY, tx, splitY, tx, splitY + r),
    `L ${tx} ${ty}`,
  ].join(' ');
}

/**
 * A pass-through arm's route when the straight way down is taken by another arm's cards (see
 * `CanvasEdge.data.lane`): out to the arm's own empty column like any fork, down that column
 * past the arms, and back in to the target.
 */
export function lanePath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  lane: number,
  splitY: number
): string {
  const rejoinY = Math.max(splitY, ty - LANE_REJOIN);
  const out = Math.sign(lane - sx);
  const back = Math.sign(tx - lane);
  const drop = rejoinY - splitY;
  const r1 = Math.max(0, Math.min(BEND, Math.abs(lane - sx) / 2, splitY - sy, drop / 2));
  const r2 = Math.max(0, Math.min(BEND, Math.abs(tx - lane) / 2, drop / 2, ty - rejoinY));
  return [
    `M ${sx} ${sy}`,
    `L ${sx} ${splitY - r1}`,
    corner(sx, splitY - r1, sx, splitY, sx + out * r1, splitY),
    `L ${lane - out * r1} ${splitY}`,
    corner(lane - out * r1, splitY, lane, splitY, lane, splitY + r1),
    `L ${lane} ${rejoinY - r2}`,
    corner(lane, rejoinY - r2, lane, rejoinY, lane + back * r2, rejoinY),
    `L ${tx - back * r2} ${rejoinY}`,
    corner(tx - back * r2, rejoinY, tx, rejoinY, tx, rejoinY + r2),
    `L ${tx} ${ty}`,
  ].join(' ');
}

/**
 * Custom edge with an HTML label: SVG EdgeText's height floats with the font's
 * bounding box, and only HTML can be pinned to exact pixels.
 *
 * Labels anchor one of two ways — never at the path midpoint, since a short
 * horizontal run would disappear entirely behind the pill:
 * - target: above the arm's entry corner (a real arm; customer.io's position)
 * - source: right below the deciding node (empty pass-through arm, which also
 *   keeps several merge-edge labels from colliding at the far end)
 */
function WorkflowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  style,
  data,
}: EdgeProps<WfEdge>) {
  /*
   * Both label anchors have to end up sitting ON their own line. A target
   * anchor already does — the pill hangs in the target's column, which the path
   * descends through. A source anchor hangs directly under the deciding node,
   * where the path has already turned away at FORK_STEM, leaving the pill
   * stranded in open space; so for those the stem runs all the way down to the
   * pill and turns behind it. A pass-through arm sent down its own column (a
   * lane) is in the first case: the pill hangs in that column, on the line.
   */
  const lane = data?.lane;
  const anchoredAtSource = data?.anchor === 'source' && lane === undefined;
  const splitY = label
    ? sourceY + (anchoredAtSource ? LABEL_DROP : FORK_STEM)
    : (sourceY + targetY) / 2;
  const path =
    lane === undefined
      ? orthogonalPath(sourceX, sourceY - HANDLE_INSET, targetX, targetY + HANDLE_INSET, splitY)
      : lanePath(sourceX, sourceY - HANDLE_INSET, targetX, targetY + HANDLE_INSET, lane, splitY);
  // The label hangs below the split line, pinned to its own arm's column
  const labelPos = {
    x: lane ?? (anchoredAtSource ? sourceX : targetX),
    y: sourceY + LABEL_DROP,
  };
  return (
    <>
      <BaseEdge id={id} path={path} style={style} />
      <EdgeLabelRenderer>
        {/*
          Connection point: a hollow dot instead of an arrowhead. Drawn as HTML
          rather than SVG because SVG paints in document order — a long
          pass-through connector running down the same column is a later sibling
          and would draw straight through a dot belonging to an earlier edge.
          The HTML layer sits above every path, so no line can cross it.
        */}
        <div
          style={{
            ...dotStyle,
            /* Lit with its line; above an unlit dot where two arms meet one card. */
            ...(style?.strokeWidth === undefined
              ? {}
              : { borderColor: 'var(--color-accent-text)', borderWidth: 2, zIndex: 1 }),
            transform: `translate(-50%, -50%) translate(${targetX}px, ${targetY + HANDLE_INSET - DOT_R}px)`,
          }}
        />
        {!!label && (
          <div
            style={{
              ...edgeLabelStyle,
              /* On a test run's path, the arm's pill lights with its line. */
              ...(style?.strokeWidth === undefined
                ? {}
                : {
                    borderColor: 'var(--color-accent-text)',
                    boxShadow: '0 0 0 1px var(--color-accent-text)',
                    color: 'var(--color-primary)',
                  }),
              transform: `translate(-50%, -50%) translate(${labelPos.x}px, ${labelPos.y}px)`,
            }}
          >
            {label}
          </div>
        )}
      </EdgeLabelRenderer>
    </>
  );
}

export const edgeTypes = { wf: WorkflowEdge };

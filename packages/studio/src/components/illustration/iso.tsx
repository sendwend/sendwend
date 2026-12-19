import { type ReactNode, createContext, use, useId } from 'react';
import { cn } from '../../utils/cn';

/*
 * Isometric line drawing. Ground points are (x, y), z is up, and the eye looks from +x +y, so a
 * larger x + y is nearer and is drawn later. A flat part is drawn in 2D inside `Flat`, whose
 * transform lays it on a horizontal plane: its rounded corners and circles come out projected.
 */

const COS = Math.cos(Math.PI / 6);
const SIN = 0.5;

/** Where a ground point lands on the page. */
export const project = (x: number, y: number, z = 0): [number, number] => [
  (x - y) * COS,
  (x + y) * SIN - z,
];

const point = (x: number, y: number, z = 0) =>
  project(x, y, z)
    .map((value) => value.toFixed(1))
    .join(' ');

/** Detail lines: thinner and quieter than outlines. */
export const DETAIL = 'fill-none stroke-secondary stroke-1';
/** What is missing or not there yet: dashed, quieter. */
export const ABSENT = 'fill-none stroke-secondary stroke-1 [stroke-dasharray:4_4]';

const Dots = createContext('');

/** The drawing: outlines in the text color and faces in the card color, so it turns with the theme. */
export function Iso({
  label,
  viewBox,
  className,
  children,
}: {
  label: string;
  viewBox: string;
  className?: string;
  children: ReactNode;
}) {
  const id = `dots${useId().replaceAll(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={viewBox}
      className={cn(
        'h-auto w-full fill-card stroke-current stroke-[1.5] text-primary [stroke-linecap:round] [stroke-linejoin:round] **:[vector-effect:non-scaling-stroke]',
        className
      )}
    >
      <defs>
        <pattern id={id} width="3" height="3" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="0.6" className="fill-secondary stroke-none opacity-60" />
        </pattern>
      </defs>
      <Dots value={`url(#${id})`}>{children}</Dots>
    </svg>
  );
}

/** A horizontal plane at height z; its children are drawn in ground coordinates. */
export function Flat({ z = 0, children }: { z?: number; children: ReactNode }) {
  return <g transform={`matrix(${COS} ${SIN} ${-COS} ${SIN} 0 ${-z})`}>{children}</g>;
}

/** The dashed ground: a square field of cells, its lines left open at the ends. */
export function Ground({ from, to, step = 28 }: { from: number; to: number; step?: number }) {
  const lines: string[] = [];
  const over = step * 0.4;
  for (let at = from; at <= to; at += step) {
    lines.push(`M${from - over} ${at}H${to + over}`, `M${at} ${from - over}V${to + over}`);
  }
  return (
    <Flat>
      <path
        d={lines.join('')}
        className="fill-none stroke-(--color-edge-strong) stroke-1 [stroke-dasharray:3_4]"
      />
    </Flat>
  );
}

/** A dotted patch on the ground: the shadow of what stands or floats above it. */
export function Shadow({ x, y, w, d }: { x: number; y: number; w: number; d: number }) {
  const dots = use(Dots);
  return (
    <Flat>
      <rect x={x} y={y} width={w} height={d} rx={6} fill={dots} className="stroke-none" />
    </Flat>
  );
}

/** A rounded sheet lying at height z; its children are drawn on it from its own corner. */
export function Sheet({
  x,
  y,
  w,
  d,
  z = 0,
  absent = false,
  children,
}: {
  x: number;
  y: number;
  w: number;
  d: number;
  z?: number;
  /** Only its outline, dashed: a place where something is not yet. */
  absent?: boolean;
  children?: ReactNode;
}) {
  return (
    <Flat z={z}>
      <g transform={`translate(${x} ${y})`}>
        <rect width={w} height={d} rx={6} className={cn(absent && ABSENT)} />
        {children}
      </g>
    </Flat>
  );
}

/**
 * An upright panel facing the viewer's left, standing along x at depth y. Its children are drawn on
 * it in plain 2D from its top left corner, across and down.
 */
export function Panel({
  x,
  y,
  z = 0,
  w,
  h,
  absent = false,
  radius = 6,
  children,
}: {
  x: number;
  y: number;
  z?: number;
  w: number;
  h: number;
  /** Only its outline, dashed: a panel that is not there yet. */
  absent?: boolean;
  /** Corner radius; a phone is rounder than a page. */
  radius?: number;
  children?: ReactNode;
}) {
  return (
    <g transform={`matrix(${COS} ${SIN} 0 1 ${point(x, y, z + h)})`}>
      <rect width={w} height={h} rx={radius} className={cn(absent && ABSENT)} />
      {children}
    </g>
  );
}

/** A box standing at height z: `solid` fills it with the ink, `absent` leaves only dashed edges. */
export function Block({
  x,
  y,
  z = 0,
  w,
  d,
  h,
  solid = false,
  absent = false,
}: {
  x: number;
  y: number;
  z?: number;
  w: number;
  d: number;
  h: number;
  solid?: boolean;
  absent?: boolean;
}) {
  const t = z + h;
  const face = (corners: [number, number, number][]) =>
    `M${corners.map(([a, b, c]) => point(a, b, c)).join('L')}Z`;
  const top = face([
    [x, y, t],
    [x + w, y, t],
    [x + w, y + d, t],
    [x, y + d, t],
  ]);
  const right = face([
    [x + w, y, t],
    [x + w, y + d, t],
    [x + w, y + d, z],
    [x + w, y, z],
  ]);
  const left = face([
    [x, y + d, t],
    [x + w, y + d, t],
    [x + w, y + d, z],
    [x, y + d, z],
  ]);
  return (
    <g className={cn(solid && 'fill-current', absent && ABSENT)}>
      <path d={left} />
      <path d={right} />
      <path d={top} />
      {/* A solid box reads as one shape until the edges meeting at its near corner are drawn. */}
      {solid && (
        <path
          d={`M${point(x, y + d, t)}L${point(x + w, y + d, t)}L${point(x + w, y, t)}M${point(x + w, y + d, t)}L${point(x + w, y + d, z)}`}
          className="fill-none stroke-(--color-card) stroke-1"
        />
      )}
    </g>
  );
}

/** A cylinder standing at height z, with a ring at each height in `rings`: a database. */
export function Can({
  x,
  y,
  z = 0,
  r,
  h,
  rings = [],
}: {
  x: number;
  y: number;
  z?: number;
  r: number;
  h: number;
  rings?: number[];
}) {
  /* A circle on the ground projects to an ellipse this wide and half as tall. */
  const rx = r * Math.SQRT2 * COS;
  const ry = r * Math.SQRT2 * SIN;
  const [cx, cy] = project(x, y, z);
  const front = (at: number) => `M${cx - rx} ${cy - at}A${rx} ${ry} 0 0 0 ${cx + rx} ${cy - at}`;
  return (
    <g>
      <path d={`${front(0)}V${cy - h}H${cx - rx}Z`} />
      {rings.map((ring) => (
        <path key={ring} d={front(ring)} className="fill-none" />
      ))}
      <ellipse cx={cx} cy={cy - h} rx={rx} ry={ry} />
    </g>
  );
}

/** A line along the ground (or at height z) through the given points; dashed when `absent`. */
export function Trace({
  points,
  z = 0,
  absent = false,
  className,
}: {
  points: readonly (readonly [number, number])[];
  z?: number;
  absent?: boolean;
  className?: string;
}) {
  return (
    <path
      d={`M${points.map(([a, b]) => point(a, b, z)).join('L')}`}
      className={cn('fill-none', absent ? ABSENT : 'stroke-1', className)}
    />
  );
}

/** A dashed vertical line between two heights: what ties a floating part to the ground. */
export function Stem({ x, y, from = 0, to }: { x: number; y: number; from?: number; to: number }) {
  return (
    <path
      d={`M${point(x, y, from)}L${point(x, y, to)}`}
      className="fill-none stroke-1 [stroke-dasharray:3_3]"
    />
  );
}

/** The accent dot: the one live thing in a drawing. */
export function Spark({ x, y, z = 0, r = 3.5 }: { x: number; y: number; z?: number; r?: number }) {
  const [cx, cy] = project(x, y, z);
  return <circle cx={cx} cy={cy} r={r} className="fill-(--color-accent) stroke-1" />;
}

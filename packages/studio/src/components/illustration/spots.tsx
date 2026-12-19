import type { ReactNode } from 'react';
import {
  ABSENT,
  Block,
  Can,
  DETAIL,
  Flat,
  Ground,
  Iso,
  Panel,
  Shadow,
  Sheet,
  Spark,
  Trace,
  project,
} from './iso';

/*
 * Spot illustrations for the Studio's empty states, one per kind of empty. Shown only where a whole
 * page or panel is empty, never inside a table.
 *
 * They are one set because they share one scale:
 * - one frame (340 by 270) and one ground, which stays the quietest thing in the picture;
 * - one hero, from half to four fifths of the frame's width, and at most two lesser parts beside it
 *   at a half or a third of its size, overlapping it or floating over it rather than scattered;
 * - one size per thing, wherever it appears: a list or a canvas is 180 by 130, a window 150 by 104,
 *   a phone 54 by 108, a database 28 across its radius and 46 tall, a person 34 wide and 53 tall;
 * - solid for what is there, dashed for what is not yet, and one accent at most.
 */

interface Props {
  /** What the picture says, for a screen reader; it sits beside a title that says the rest. */
  label?: string;
  className?: string;
}

/** The shared frame, moved so that the drawing's own middle is in the middle of it. */
function Frame({
  label,
  className,
  middle: [x, y],
  children,
}: {
  label: string;
  className?: string | undefined;
  middle: readonly [number, number];
  children: ReactNode;
}) {
  return (
    <Iso
      label={label}
      viewBox={`${x - 170} ${y - 135} 340 270`}
      {...(className === undefined ? {} : { className })}
    >
      <Ground from={-80} to={80} step={40} />
      {children}
    </Iso>
  );
}

const LIST = { x: -90, y: -65, w: 180, d: 130 } as const;
const ROWS = [0, 1, 2, 3] as const;

/** A list lying on the ground: its head, and rows of an avatar and two texts. */
function List({ absent = false }: { absent?: boolean }) {
  return (
    <>
      <Shadow x={LIST.x + 12} y={LIST.y + 12} w={LIST.w} d={LIST.d} />
      <Sheet {...LIST}>
        <path d={`M0 22H${LIST.w}M14 11h30M104 11h22`} className={DETAIL} />
        <g className={absent ? ABSENT : DETAIL}>
          {ROWS.map((row) => (
            <g key={row} transform={`translate(0 ${36 + row * 26})`}>
              <circle cx={21} cy={0} r={7} />
              <path d={`M38 0h${row % 2 === 0 ? 50 : 38}M104 0h${row % 2 === 0 ? 34 : 46}`} />
            </g>
          ))}
        </g>
      </Sheet>
    </>
  );
}

/** Dashed like `ABSENT`, but hiding what is behind it. */
const GHOST = 'stroke-secondary stroke-1 [stroke-dasharray:4_4]';

/** A person as a game piece, standing on a ground point. */
function Person({ x, y, absent = false }: { x: number; y: number; absent?: boolean }) {
  const [cx, cy] = project(x, y);
  return (
    <g transform={`translate(${cx.toFixed(1)} ${cy.toFixed(1)})`} className={absent ? GHOST : ''}>
      <path d="M-17 0V-15A17 17 0 0 1 17 -15V0A17 8.5 0 0 1 -17 0Z" />
      <circle cy={-42} r={11} />
    </g>
  );
}

/** A mark in a circle, facing the viewer. */
function Cross({ x, y, z = 0, r }: { x: number; y: number; z?: number; r: number }) {
  const [cx, cy] = project(x, y, z);
  const arm = r * 0.38;
  return (
    <g transform={`translate(${cx.toFixed(1)} ${cy.toFixed(1)})`}>
      <circle r={r} />
      <path d={`M${-arm} ${-arm}L${arm} ${arm}M${arm} ${-arm}L${-arm} ${arm}`} />
    </g>
  );
}

/** A window whose chart has no line, and the database it should read, unplugged. */
export function NotConnected({
  label = 'A window with an empty chart, unplugged from its database',
  className,
}: Props) {
  return (
    <Frame label={label} className={className} middle={[2, -52]}>
      <Shadow x={-114} y={-30} w={150} d={16} />
      <Panel x={-120} y={-30} w={150} h={104}>
        <path d="M0 18H150" className={DETAIL} />
        <circle cx={11} cy={9} r={2.5} className={DETAIL} />
        <circle cx={20} cy={9} r={2.5} className={DETAIL} />
        <circle cx={29} cy={9} r={2.5} className={DETAIL} />
        <path d="M18 32V86H134" className="fill-none stroke-1" />
        <path d="M28 72L50 56L70 64L94 42L126 50" className={ABSENT} />
      </Panel>
      <Trace
        points={[
          [-76, -30],
          [-76, 52],
          [-52, 52],
        ]}
        className="stroke-[1.5]"
      />
      {/* The plug and its two pins, and the socket they do not reach. */}
      <Block x={-52} y={39} w={28} d={26} h={18} solid />
      <Trace
        points={[
          [-24, 46],
          [-10, 46],
        ]}
        z={9}
        className="stroke-[2.5]"
      />
      <Trace
        points={[
          [-24, 58],
          [-10, 58],
        ]}
        z={9}
        className="stroke-[2.5]"
      />
      <Trace
        points={[
          [38, 52],
          [85, 52],
          [85, 36],
        ]}
        className="stroke-[1.5]"
      />
      <Block x={10} y={38} w={28} d={28} h={20} />
      <Shadow x={68} y={-8} w={46} d={46} />
      <Can x={85} y={8} r={28} h={46} rings={[15, 30]} />
    </Frame>
  );
}

/** A stack of profile cards, the front one with nobody on it, and a plus to add someone. */
export function NoPeople({
  label = 'A stack of profile cards, the front one blank, and a plus',
  className,
}: Props) {
  const card = { x: -75, w: 150, h: 104 };
  const [cx, cy] = project(card.x + card.w, 34, card.h);
  return (
    <Frame label={label} className={className} middle={[0, -48]}>
      <Shadow x={card.x + 8} y={-34} w={card.w} d={84} />
      <Panel {...card} y={-34} />
      <Panel {...card} y={0} />
      <Panel {...card} y={34}>
        <g className={ABSENT}>
          <circle cx={42} cy={38} r={14} />
          <path d="M18 82V80A24 20 0 0 1 66 80V82Z" />
          <path d="M86 34h44M86 52h32M86 70h40" />
        </g>
      </Panel>
      <g transform={`translate(${cx.toFixed(1)} ${cy.toFixed(1)})`}>
        <circle r={17} className="fill-(--color-accent)" />
        <path d="M-7 0H7M0 -7V7" className="text-[#18181b]" />
      </g>
    </Frame>
  );
}

/** A step of a journey; one to come lies lower than the trigger that stands. */
const STEP = { w: 40, d: 34 } as const;

/** A canvas with its trigger in place, and the steps after it only outlined. */
export function FirstWorkflow({
  label = 'A canvas with a trigger, and outlines of the steps to come',
  className,
}: Props) {
  return (
    <Frame label={label} className={className} middle={[0, -8]}>
      <Shadow x={LIST.x + 12} y={LIST.y + 12} w={LIST.w} d={LIST.d} />
      <Sheet {...LIST}>
        <path d="M52 65H70M110 65H120V34H128M120 65V96H128" className={ABSENT} />
      </Sheet>
      <Block x={38} y={-48} {...STEP} h={8} absent />
      <Block x={-20} y={-17} {...STEP} h={8} absent />
      <Block x={38} y={14} {...STEP} h={8} absent />
      <Block x={-78} y={-17} {...STEP} h={22} solid />
      <Spark x={-58} y={0} z={22} r={5} />
    </Frame>
  );
}

/** A list under a magnifier that has nothing in its glass. */
export function NoResults({
  label = 'A magnifier over a list, with nothing in it',
  className,
}: Props) {
  const glass = { x: 4, y: 4, r: 36, z: 44, thick: 9 };
  return (
    <Frame label={label} className={className} middle={[0, -10]}>
      <List />
      <Flat>
        <circle
          cx={glass.x}
          cy={glass.y}
          r={glass.r}
          fill="currentColor"
          className="stroke-none opacity-10"
        />
      </Flat>
      <Can x={glass.x} y={glass.y} z={glass.z} r={glass.r} h={glass.thick} />
      <Flat z={glass.z + glass.thick}>
        <circle cx={glass.x} cy={glass.y} r={glass.r - 7} className="stroke-1" />
        <path d={`M${glass.x - 13} ${glass.y}h26`} className={ABSENT} />
      </Flat>
      <Block
        x={glass.x + glass.r - 1}
        y={glass.y - 7}
        z={glass.z}
        w={54}
        d={14}
        h={glass.thick}
        solid
      />
    </Frame>
  );
}

/** A database whose middle disk has slipped out of the stack. */
export function LoadFailed({ label = 'A database with a disk out of place', className }: Props) {
  const disk = { r: 50, h: 32 };
  return (
    <Frame label={label} className={className} middle={[10, -34]}>
      <Shadow x={-44} y={-44} w={112} d={112} />
      <Can x={0} y={0} {...disk} />
      <Can x={24} y={-24} z={disk.h} {...disk} />
      <Can x={0} y={0} z={disk.h * 2} {...disk} />
      <Cross x={62} y={-62} z={disk.h * 2 + 16} r={17} />
    </Frame>
  );
}

const BOX = { w: 56, d: 56, h: 36 } as const;

/** Three boxes of four, and the outline of the one that is not there. */
export function NotFound({
  label = 'Three boxes, and an empty place for a fourth',
  className,
}: Props) {
  return (
    <Frame label={label} className={className} middle={[0, -18]}>
      <Shadow x={-62} y={-62} w={56} d={56} />
      <Shadow x={26} y={-62} w={56} d={56} />
      <Shadow x={-62} y={26} w={56} d={56} />
      <Block x={-72} y={-72} {...BOX} />
      <Block x={16} y={-72} {...BOX} />
      <Block x={-72} y={16} {...BOX} />
      <Shadow x={16} y={16} w={56} d={56} />
      <Block x={16} y={16} {...BOX} absent />
    </Frame>
  );
}

/** An email, a push and a chat message, each with nothing written in it. */
export function NoTemplates({
  label = 'An email, a push and a chat message, none written yet',
  className,
}: Props) {
  return (
    <Frame label={label} className={className} middle={[-12, -44]}>
      <Shadow x={-104} y={-40} w={150} d={16} />
      <Panel x={-110} y={-40} w={150} h={104}>
        <path d="M0 18H150M14 9h40" className={DETAIL} />
        <rect x={26} y={32} width={66} height={44} rx={4} className={DETAIL} />
        <path d="M26 36L59 58L92 36" className={DETAIL} />
        <path d="M26 89h66" className={ABSENT} />
      </Panel>
      <Shadow x={66} y={46} w={54} d={12} />
      <Panel x={62} y={46} w={54} h={108} radius={10}>
        <rect x={7} y={24} width={40} height={24} rx={5} className={ABSENT} />
        <path d="M20 8h14M18 101h18" className={DETAIL} />
        <circle cx={47} cy={24} r={5} className="fill-(--color-accent) stroke-1" />
      </Panel>
      <Shadow x={-96} y={50} w={88} d={12} />
      <Panel x={-100} y={50} z={10} w={88} h={50}>
        <path d="M14 18h60M14 32h36" className={ABSENT} />
      </Panel>
    </Frame>
  );
}

/** People standing around a platform that has nobody on it. */
export function NoSegments({
  label = 'People around an empty platform, where a segment would stand',
  className,
}: Props) {
  return (
    <Frame label={label} className={className} middle={[0, -14]}>
      <Person x={-74} y={-74} />
      <Person x={-92} y={14} />
      <Person x={14} y={-92} />
      <Shadow x={-38} y={-38} w={100} d={100} />
      <Can x={6} y={6} r={58} h={10} />
      <g transform="translate(0 -10)">
        <Person x={6} y={6} absent />
      </g>
    </Frame>
  );
}

/** Every spot, by name, for the design system. */
export const SPOTS = {
  NotConnected,
  NoPeople,
  FirstWorkflow,
  NoTemplates,
  NoSegments,
  NoResults,
  LoadFailed,
  NotFound,
} as const;

import type { ConditionIR, NodeIR, WorkflowIR } from 'sendwend';
import type { NodeStats } from '../config';

/**
 * Tree layout: IR → react-flow nodes and edges.
 *
 * IR is a structured tree rather than an arbitrary graph, so dagre/elkjs are
 * unnecessary: a vertical spine, branch columns fanning out left and right,
 * and rejoin edges — customer.io's look, computed in a single recursion.
 * Layout is a pure function: the same IR (plus optional stats) always yields
 * the same picture.
 */

export type NodeCategory = 'trigger' | 'message' | 'delay' | 'control' | 'data' | 'exit';

export type NodeIcon =
  | 'trigger'
  | 'email'
  | 'sms'
  | 'push'
  | 'in_app'
  | 'slack'
  | 'discord'
  | 'survey'
  | 'delay'
  | 'time_window'
  | 'wait_until'
  | 'branch'
  | 'filter'
  | 'cohort'
  | 'exit'
  | 'send_event'
  | 'action';

export interface CanvasNodeData extends Record<string, unknown> {
  title: string;
  subtitle?: string;
  category: NodeCategory;
  /** card: the regular card (icon + title + subtitle + count badge); icon: icon-only pill (exit). */
  variant: 'card' | 'icon';
  icon: NodeIcon;
  /** How many users currently sit on this node (runtime stats, injected via `stats`). */
  count?: number;
}

/** Card sizes: the single source shared by layout and renderer, all on the 16/8 grid. */
export const CARD_SIZE = { w: 288, h: 64 } as const;
/**
 * The icon variant renders as an auto-width pill, so only its height is known
 * here. It is laid out in a card-width box and centred inside it: guessing the
 * pill's width instead put its visual centre a couple of pixels off the column
 * the connectors are drawn down, which reads as a crooked line.
 */
export const ICON_SIZE = { w: CARD_SIZE.w, h: 32 } as const;

export interface CanvasNode {
  id: string;
  type: 'wf';
  position: { x: number; y: number };
  data: CanvasNodeData;
}

export interface CanvasEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /**
   * Label anchor: `target` = the arm's entry corner (real arm); `source` = just below the deciding node (empty pass-through arm).
   * `lane` is the x of the empty arm's own column, set when the straight way down from the
   * deciding node is taken by another arm's cards: the connector then runs down that column and
   * turns back to its target below the arms, with its label hanging in the column.
   */
  data?: { anchor: 'source' | 'target'; lane?: number };
  /** The connector's stroke, set over the default one (a test run lights its path). */
  style?: { stroke: string; strokeWidth?: number; strokeDasharray?: string; opacity?: number };
}

/**
 * Tiered spacing: straight sequences stay tight, forks open up (room for the
 * rounded split, the hanging labels, and a future insert-action button), and
 * rejoins get slightly more than a sequence gap so merge lines have space.
 */
const W = CARD_SIZE.w;
const VGAP = 48; // node → node inside a sequence
const FORK_GAP = 112; // branching node's bottom → arm top (stem splits at 28, labels hang at 56)
const REJOIN_EXTRA = 24; // added on top of VGAP at a rejoin
const HGAP = 88;

function nodeSize(n: NodeIR): { w: number; h: number } {
  return n.type === 'exit' ? ICON_SIZE : CARD_SIZE;
}

/** Common abstraction for nodes with child groups: branch cases/otherwise, cohort arms, waitUntil's timeout lane. */
interface Group {
  label: string;
  nodes: NodeIR[];
}

/** Property operator → label symbol (math signs for eq/ne/gt/lt; set and text operators keep short words). */
const OP_LABEL: Record<string, string> = {
  eq: '=',
  ne: '≠',
  gt: '>',
  lt: '<',
  between: 'between',
  in_array: 'in',
  not_in_array: 'not in',
  exists: 'exists',
  not_exists: 'not exists',
  contains: 'contains',
  not_contains: 'not contains',
};

/**
 * What starts a workflow, as one line: `event sign_up where email exists`, `enters segment
 * inactive_30d`, `on 2026-12-25 09:00:00`, `broadcast`, `webhook`.
 */
export function triggerLabel(t: WorkflowIR['trigger']): string {
  if (t.type === 'event') {
    const where = t.where ?? t.filter;
    return where === undefined
      ? `event ${t.event}`
      : `event ${t.event} where ${conditionLabel(where, '…')}`;
  }
  if (t.type === 'segment') return `enters segment ${t.segment}`;
  if (t.type === 'date') {
    return t.filter === undefined
      ? `on ${t.at}`
      : `on ${t.at} where ${conditionLabel(t.filter, '…')}`;
  }
  if (t.type === 'broadcast') {
    return t.filter === undefined
      ? 'broadcast'
      : `broadcast where ${conditionLabel(t.filter, '…')}`;
  }
  return 'webhook';
}

export function conditionLabel(c: ConditionIR, fallback: string): string {
  if (c.type === 'segment') return c.segment;
  if (c.type === 'not') return `not ${conditionLabel(c.condition, fallback)}`;
  if (c.type === 'property' || c.type === 'trigger_payload') {
    // A field of the event that started the journey reads as `trigger.<field>`, apart from a
    // profile property of the same name
    const path = c.type === 'property' ? c.path : `trigger.${c.path}`;
    const op = OP_LABEL[c.op] ?? c.op;
    const value =
      c.op === 'between'
        ? `${c.values?.[0]} – ${c.values?.[1]}`
        : c.op === 'in_array' || c.op === 'not_in_array'
          ? `[${c.values?.join(', ')}]`
          : c.value !== undefined
            ? String(c.value)
            : '';
    return value === '' ? `${path} ${op}` : `${path} ${op} ${value}`;
  }
  if (c.type === 'performed') return `did ${c.event}`;
  if (c.type === 'reachable') return `reachable by ${c.channel}`;
  if (c.type === 'and' || c.type === 'or') {
    return c.conditions.map((child) => conditionLabel(child, fallback)).join(` ${c.type} `);
  }
  return fallback;
}

export function groupsOf(n: NodeIR): Group[] | null {
  switch (n.type) {
    case 'branch': {
      const groups = n.cases.map((c, i) => ({
        label: c.label ?? conditionLabel(c.condition, `case ${i + 1}`),
        nodes: c.flow,
      }));
      groups.push({ label: 'else', nodes: n.otherwise ?? [] });
      return groups;
    }
    case 'cohort':
      return n.arms.map((a) => ({ label: `${a.name} · ${a.weight}%`, nodes: a.flow }));
    case 'wait_until':
      if (Array.isArray(n.onTimeout)) {
        return [
          { label: 'met', nodes: [] },
          { label: 'timeout', nodes: n.onTimeout },
        ];
      }
      return null;
    default:
      return null;
  }
}

function seqWidth(nodes: NodeIR[]): number {
  return nodes.length === 0 ? W : Math.max(...nodes.map(nodeWidth));
}

function nodeWidth(n: NodeIR): number {
  const groups = groupsOf(n);
  if (!groups) return nodeSize(n).w;
  return forkColumns(groups).width;
}

/**
 * Edge label pills size to their text, which the layout cannot measure: this errs wide, so a
 * column that makes room for its label really does. Matches the pill in workflow-canvas.tsx —
 * Inter 12px medium, 12px padding a side and a 1px border. Latin glyphs average well under
 * 7px there; CJK and other wide glyphs run a full em.
 */
const LABEL_CHAR = 7;
const LABEL_WIDE_CHAR = 12;
const LABEL_CHROME = 26;
/** The least space between two label pills hanging on the same line. */
const LABEL_GAP = 16;

export function labelWidth(label: string): number {
  let w = LABEL_CHROME;
  for (const ch of label) w += (ch.codePointAt(0) ?? 0) >= 0x2e80 ? LABEL_WIDE_CHAR : LABEL_CHAR;
  return Math.ceil(w);
}

/**
 * Where a fork's arms go, relative to the deciding node's centre line.
 *
 * Every column is at least as wide as its own label, so labels of arms with cards never touch.
 * An empty arm is the exception: it rejoins straight down the centre line, so its label hangs
 * there rather than in its column, and a long label on a neighbouring arm can run into it
 * (`not used_masked_editing and used_reference_editing` over `else`). The arms on that side
 * are pushed outward until the two clear each other, and the fork's width stays symmetric
 * about the centre line, since the parent lays the fork out centred.
 *
 * `lanes`: the centre line is taken — by an arm's cards, or by more than one empty arm — so
 * every empty arm runs down its own column instead, its label with it.
 */
function forkColumns(groups: Group[]): { centers: number[]; lanes: boolean; width: number } {
  // Each arm's subtree is measured once: measuring it again below would double the work at
  // every level of nesting
  const cards = groups.map((g) => Math.max(W, seqWidth(g.nodes)));
  const widths = groups.map((g, i) => Math.max(cards[i] ?? W, labelWidth(g.label)));
  const total = widths.reduce((a, b) => a + b, 0) + HGAP * (groups.length - 1);
  const lefts: number[] = [];
  let x = -total / 2;
  for (const w of widths) {
    lefts.push(x);
    x += w + HGAP;
  }
  const empty = groups.map((g) => g.nodes.length === 0);
  const lanes =
    empty.filter(Boolean).length > 1 ||
    groups.some((_, i) => {
      // The arm's cards, not its column: a column a long label widened is empty at its edges
      if (empty[i]) return false;
      const half = (cards[i] ?? W) / 2;
      const centre = (lefts[i] ?? 0) + (widths[i] ?? 0) / 2;
      return centre - half < 0 && 0 < centre + half;
    });

  if (!lanes) {
    const middle = groups.findIndex((_, i) => empty[i]);
    if (middle !== -1) {
      // One label sits on the centre line: clear it from the nearest label on each side
      const half = labelWidth(groups[middle]?.label ?? '') / 2 + LABEL_GAP;
      const labelEdge = (i: number, side: 1 | -1): number =>
        (lefts[i] ?? 0) + (widths[i] ?? 0) / 2 + (side * labelWidth(groups[i]?.label ?? '')) / 2;
      const push = (from: number, to: number, step: 1 | -1, side: 1 | -1): void => {
        if (from < 0 || from >= groups.length) return;
        // The neighbour's near edge is `side` from its centre: right edge for arms to the left
        const overlap = side === 1 ? labelEdge(from, 1) + half : half - labelEdge(from, -1);
        if (overlap <= 0) return;
        for (let i = from; i !== to; i += step) lefts[i] = (lefts[i] ?? 0) - side * overlap;
      };
      push(middle - 1, -1, -1, 1);
      push(middle + 1, groups.length, 1, -1);
    }
  }

  const reach = Math.max(
    ...lefts.map((l, i) => Math.max(Math.abs(l), Math.abs(l + (widths[i] ?? 0))))
  );
  return {
    centers: lefts.map((l, i) => l + (widths[i] ?? 0) / 2),
    lanes,
    width: 2 * reach,
  };
}

const CHANNEL_TITLE: Record<string, string> = {
  email: 'Email',
  sms: 'SMS',
  push: 'Push Notification',
  in_app: 'In-App Message',
  slack: 'Slack Message',
  discord: 'Discord Message',
  survey: 'Survey',
};

function nodeData(n: NodeIR): CanvasNodeData {
  switch (n.type) {
    case 'message':
      return {
        title: CHANNEL_TITLE[n.channel] ?? n.channel,
        subtitle: n.devices === 'latest' ? `${n.template} · latest device` : n.template,
        category: 'message',
        variant: 'card',
        icon: n.channel,
      };
    case 'delay':
      return {
        title: 'Time Delay',
        subtitle: `Wait ${n.duration.value}`,
        category: 'delay',
        variant: 'card',
        icon: 'delay',
      };
    case 'random_delay':
      return {
        title: 'Randomized Delay',
        subtitle: `Wait ${n.min.value} – ${n.max.value}`,
        category: 'delay',
        variant: 'card',
        icon: 'delay',
      };
    case 'time_window':
      return {
        title: 'Time Window',
        subtitle: `${n.days.join(' ')} ${n.between[0]}–${n.between[1]}`,
        category: 'delay',
        variant: 'card',
        icon: 'time_window',
      };
    case 'wait_until':
      return {
        title: `Wait until ${conditionLabel(n.condition, '…')}`,
        // A timeout flow is drawn as its own arm; the two that are not must still read apart —
        // one ends the journey, the other goes on to the next node
        subtitle: Array.isArray(n.onTimeout)
          ? `timeout ${n.timeout.value}`
          : `timeout ${n.timeout.value} → ${n.onTimeout === 'exit' ? 'exit' : 'continue'}`,
        category: 'delay',
        variant: 'card',
        icon: 'wait_until',
      };
    case 'branch': {
      const arms = n.cases.length + 1;
      return {
        title: n.label ?? (n.cases.length > 1 ? 'Multi-Split Branch' : 'True/False Branch'),
        subtitle: `${arms} arms, first match`,
        category: 'control',
        variant: 'card',
        icon: 'branch',
      };
    }
    case 'filter':
      return {
        title: 'Filter',
        subtitle: n.reason ?? 'only continue if…',
        category: 'control',
        variant: 'card',
        icon: 'filter',
      };
    case 'cohort':
      return {
        title: 'Random Cohort',
        subtitle: n.arms.map((a) => `${a.name} ${a.weight}%`).join(' / '),
        category: 'control',
        variant: 'card',
        icon: 'cohort',
      };
    case 'exit':
      return {
        title: 'Exit',
        // reason stays off the canvas and lives in the hover tooltip
        ...(n.reason !== undefined ? { subtitle: n.reason } : {}),
        category: 'exit',
        variant: 'icon',
        icon: 'exit',
      };
    case 'send_event':
      return {
        title: 'Send Event',
        subtitle: n.event,
        category: 'data',
        variant: 'card',
        icon: 'send_event',
      };
    case 'action':
      return {
        title: 'Custom Action',
        subtitle: n.action,
        category: 'data',
        variant: 'card',
        icon: 'action',
      };
  }
}

interface Tail {
  id: string;
  label?: string;
  anchor?: 'source' | 'target';
  lane?: number;
}

export function layout(
  ir: WorkflowIR,
  stats?: NodeStats
): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  let edgeSeq = 0;

  const addNode = (id: string, x: number, y: number, data: CanvasNodeData): void => {
    const count = stats?.[id];
    nodes.push({
      id,
      type: 'wf',
      position: { x, y },
      data: count === undefined ? data : { ...data, count },
    });
  };

  const addEdges = (tails: Tail[], target: string): void => {
    for (const t of tails) {
      edges.push({
        id: `e${edgeSeq++}`,
        source: t.id,
        target,
        ...(t.label !== undefined ? { label: t.label } : {}),
        ...(t.anchor !== undefined
          ? { data: { anchor: t.anchor, ...(t.lane !== undefined ? { lane: t.lane } : {}) } }
          : {}),
      });
    }
  };

  /** Lay out one sequence recursively: `cx` is the centre line; returns the bottom y and the tails that continue downward. */
  function layoutSeq(
    seq: NodeIR[],
    cx: number,
    y: number,
    incoming: Tail[]
  ): {
    bottom: number;
    tails: Tail[];
  } {
    let curY = y;
    let tails = incoming;

    for (const n of seq) {
      const size = nodeSize(n);
      addNode(n.id, cx - size.w / 2, curY, nodeData(n));
      addEdges(tails, n.id);
      const bottom = curY + size.h;

      if (n.type === 'exit') {
        tails = []; // terminal: nothing connects downward
        curY = bottom + VGAP;
        continue;
      }

      const groups = groupsOf(n);
      if (!groups) {
        tails = [{ id: n.id }];
        curY = bottom + VGAP;
        continue;
      }

      const { centers, lanes } = forkColumns(groups);
      const groupTop = bottom + FORK_GAP;
      let maxBottom = groupTop;
      const groupTails: Tail[] = [];

      groups.forEach((g, gi) => {
        const center = cx + (centers[gi] ?? 0);
        if (g.nodes.length === 0) {
          // Empty group: the parent rejoins straight down, so anchor the label right below it
          groupTails.push({
            id: n.id,
            label: g.label,
            anchor: 'source',
            ...(lanes ? { lane: center } : {}),
          });
        } else {
          const r = layoutSeq(g.nodes, center, groupTop, [
            { id: n.id, label: g.label, anchor: 'target' },
          ]);
          groupTails.push(...r.tails);
          maxBottom = Math.max(maxBottom, r.bottom);
        }
      });

      tails = groupTails;
      curY = maxBottom + REJOIN_EXTRA;
    }

    return { bottom: curY, tails };
  }

  // Trigger node
  const t = ir.trigger;
  const triggerSubtitle =
    t.type === 'event'
      ? `${t.event}${t.filter ? ' · +filter' : ''}`
      : t.type === 'segment'
        ? `enters ${t.segment}`
        : t.type === 'date'
          ? `${t.at}${t.filter ? ' · +filter' : ''}`
          : t.type === 'broadcast'
            ? `broadcast${t.filter ? ' · +filter' : ''}`
            : 'webhook';
  addNode('__trigger', -CARD_SIZE.w / 2, 0, {
    title: 'Trigger',
    subtitle: triggerSubtitle,
    category: 'trigger',
    variant: 'card',
    icon: 'trigger',
  });

  const { bottom, tails } = layoutSeq(ir.flow, 0, CARD_SIZE.h + VGAP, [{ id: '__trigger' }]);

  // Closing Exit node (customer.io's explicit terminus); unnecessary when every path exits early
  if (tails.length > 0) {
    addNode('__end', -ICON_SIZE.w / 2, bottom, {
      title: 'Exit',
      category: 'exit',
      variant: 'icon',
      icon: 'exit',
    });
    addEdges(tails, '__end');
  }

  return { nodes, edges };
}

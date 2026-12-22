import type { TFunction } from 'i18next';
import type { ConditionIR, NodeIR, WorkflowIR } from 'sendwend';
import type { ConditionExplanation, SimulatorTraceEntry } from 'sendwend/testing';
import type { TestRunResult } from '../../server/test-run';
import { conditionLabel, groupsOf } from '../layout';
import { findNode } from '../template-refs';
import type { CanvasRun, RunMarkTone } from '../workflow-canvas/context';

/**
 * What a test run is made of, apart from React: the ways a decision can be forced, the steps the
 * timeline shows, and the run as the canvas draws it. Pure functions of the IR and the result.
 */

/** Forced decisions, by node id: a branch's case index (-1 for else), a filter's or wait's yes/no, a cohort's arm. */
export type Overrides = Record<string, number | boolean | string>;
export type OverrideValue = Overrides[string];

export type DecisionEntry = Extract<SimulatorTraceEntry, { kind: 'decision' }>;

/** The node types whose way can be forced. */
export const DECIDES: ReadonlySet<NodeIR['type']> = new Set([
  'branch',
  'filter',
  'wait_until',
  'cohort',
]);

/* --------------------------------- Labels --------------------------------- */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** How long after entry, short: `+0`, `+5m`, `+3h`, `+2d`, `+2d 4h`. */
export function offsetLabel(ms: number): string {
  if (ms < 60_000) return '+0';
  if (ms < HOUR) return `+${Math.round(ms / 60_000)}m`;
  if (ms < DAY) return `+${Math.round(ms / HOUR)}h`;
  const days = Math.floor(ms / DAY);
  const hours = Math.round((ms - days * DAY) / HOUR);
  return hours === 0 ? `+${days}d` : `+${days}d ${hours}h`;
}

/** A branch case's name: its own label, else its condition in short, else its number. */
export function caseLabel(
  branchCase: { label?: string | undefined; condition: ConditionIR },
  index: number,
  t: TFunction
): string {
  return (
    branchCase.label ?? conditionLabel(branchCase.condition, t('testRun.case', { n: index + 1 }))
  );
}

export interface Choice {
  value: OverrideValue;
  label: string;
}

/** The ways a node's decision can go. */
export function choices(node: NodeIR, t: TFunction): Choice[] {
  switch (node.type) {
    case 'branch':
      return [
        ...node.cases.map((branchCase, index) => ({
          value: index,
          label: caseLabel(branchCase, index, t),
        })),
        { value: -1, label: t('testRun.otherwise') },
      ];
    case 'filter':
      return [
        { value: true, label: t('testRun.pass') },
        { value: false, label: t('testRun.drop') },
      ];
    case 'wait_until':
      return [
        { value: true, label: t('testRun.met') },
        { value: false, label: t('testRun.timedOut') },
      ];
    case 'cohort':
      return node.arms.map((arm) => ({ value: arm.name, label: arm.name }));
    default:
      return [];
  }
}

export function choiceLabel(node: NodeIR, value: OverrideValue, t: TFunction): string {
  return choices(node, t).find((choice) => choice.value === value)?.label ?? String(value);
}

/** What a decision came to, in words: the case, the arm, met or timed out, the drawn wait. */
export function wentLabel(node: NodeIR, value: OverrideValue, t: TFunction): string {
  if (node.type === 'random_delay') return t('testRun.drew', { wait: offsetLabel(Number(value)) });
  return choiceLabel(node, value, t);
}

/* -------------------------------- Decisions ------------------------------- */

/** Where the data takes a branch or filter, from its explanation. */
function naturalChoice(
  node: NodeIR,
  explain: ConditionExplanation[] | undefined
): OverrideValue | undefined {
  if (explain === undefined) return undefined;
  if (node.type === 'branch') return explain.findIndex((part) => part.holds);
  if (node.type === 'filter') return explain[0]?.holds;
  return undefined;
}

/** Where their data takes a forced decision, in words, when its explanation says. */
export function naturalLabel(node: NodeIR, entry: DecisionEntry, t: TFunction): string | undefined {
  const byData = naturalChoice(node, entry.explain);
  return byData === undefined ? undefined : choiceLabel(node, byData, t);
}

/** Which of the node's arms (`groupsOf`) a decision's value leads into; -1 for none. */
function armIndex(node: NodeIR, value: OverrideValue, arms: number): number {
  switch (node.type) {
    case 'branch':
      return value === -1 ? arms - 1 : Number(value);
    case 'cohort':
      return node.arms.findIndex((arm) => arm.name === value);
    case 'wait_until':
      return value === true ? 0 : 1;
    default:
      return -1;
  }
}

/**
 * The overrides that still fit `ir`. An override is keyed by the node's place in the flow, so an
 * edit to the workflow can leave it on a node that is gone, or on a different kind of node, or
 * naming a case or arm that no longer exists: those are dropped rather than applied somewhere else.
 */
export function fittingOverrides(ir: WorkflowIR, overrides: Overrides): Overrides {
  const kept: Overrides = {};
  for (const [nodeId, value] of Object.entries(overrides)) {
    const node = findNode(ir, nodeId);
    if (node === undefined) continue;
    const fits =
      (node.type === 'branch' &&
        typeof value === 'number' &&
        value >= -1 &&
        value < node.cases.length) ||
      ((node.type === 'filter' || node.type === 'wait_until') && typeof value === 'boolean') ||
      (node.type === 'cohort' && node.arms.some((arm) => arm.name === value));
    if (fits) kept[nodeId] = value;
  }
  return kept;
}

/* ---------------------------------- Steps --------------------------------- */

/** The trace entries the timeline shows as steps, by index: the rest are said by other rows. */
export function stepIndexes(ir: WorkflowIR, trace: readonly SimulatorTraceEntry[]): number[] {
  const steps: number[] = [];
  trace.forEach((entry, index) => {
    if (entry.kind === 'node') {
      const node = findNode(ir, entry.nodeId);
      /* Messages, decisions and actions say what happened on rows of their own. */
      if (
        node === undefined ||
        node.type === 'message' ||
        node.type === 'action' ||
        node.type === 'random_delay' ||
        DECIDES.has(node.type)
      )
        return;
    }
    steps.push(index);
  });
  return steps;
}

/** The node a step is about, if any. */
export const stepNode = (entry: SimulatorTraceEntry | undefined): string | undefined =>
  entry !== undefined && 'nodeId' in entry ? entry.nodeId : undefined;

/* --------------------------------- Canvas --------------------------------- */

/** The canvas's picture of a whole run: the ids it reached, in order, and a pill on each. */
export function canvasRun(
  ir: WorkflowIR,
  result: TestRunResult,
  overrides: Overrides,
  t: TFunction
): CanvasRun {
  const path = ['__trigger'];
  const marks: Record<string, { label: string; tone: RunMarkTone }> = {};
  for (const entry of result.trace) {
    if (entry.kind !== 'node') continue;
    path.push(entry.nodeId);
    if (Object.hasOwn(marks, entry.nodeId)) continue;
    const when = offsetLabel(entry.at - result.startAt);
    marks[entry.nodeId] = Object.hasOwn(overrides, entry.nodeId)
      ? { label: `${t('testRun.forced')} · ${when}`, tone: 'forced' }
      : { label: `✓ ${when}`, tone: 'done' };
  }
  /* A message it reached but did not send says so, rather than a tick. */
  for (const entry of result.trace) {
    if (entry.kind !== 'skipped' || !Object.hasOwn(marks, entry.nodeId)) continue;
    marks[entry.nodeId] = {
      label: `${t('testRun.skippedMark')} · ${offsetLabel(entry.at - result.startAt)}`,
      tone: 'skipped',
    };
  }
  /* Ran off the end of the flow (not an exit, a filter, the goal): it reached the end pill. */
  const last = path.at(-1);
  const lastNode = last === undefined ? undefined : findNode(ir, last);
  if (result.ok && result.outcome.status === 'completed' && lastNode?.type !== 'exit') {
    path.push('__end');
  }
  if (!result.ok) {
    const failedAt = result.error.nodeId ?? last;
    if (failedAt !== undefined)
      marks[failedAt] = { label: `✕ ${t('testRun.failed')}`, tone: 'failed' };
  }
  return { path, marks };
}

/**
 * The canvas's picture of a run walked up to trace entry `last`: what it reached so far and, when
 * it is stopped on a decision, the connector it is about to take.
 */
export function walkedCanvasRun(
  ir: WorkflowIR,
  result: TestRunResult,
  overrides: Overrides,
  last: number,
  t: TFunction
): CanvasRun {
  const walked: TestRunResult = {
    ...result,
    ok: true,
    finalNow: result.startAt,
    outcome: { status: 'running' },
    trace: result.trace.slice(0, last + 1),
  };
  return { ...canvasRun(ir, walked, overrides, t), next: nextConnector(ir, result.trace, last) };
}

/** Stopped on a decision that forks: light the arm it takes, not yet the card it leads to. */
function nextConnector(
  ir: WorkflowIR,
  trace: readonly SimulatorTraceEntry[],
  last: number
): CanvasRun['next'] {
  const stop = trace[last] as SimulatorTraceEntry | undefined;
  if (stop?.kind !== 'decision') return undefined;
  const node = findNode(ir, stop.nodeId);
  const arms = node === undefined ? null : groupsOf(node);
  if (node !== undefined && arms !== null) {
    const index = armIndex(node, stop.value, arms.length);
    if (index >= 0 && index < arms.length) return { source: stop.nodeId, label: arms[index].label };
  }
  /* No fork (a wait that carries on either way): the line to where the run goes next. */
  const ahead = trace
    .slice(last + 1)
    .find(
      (entry): entry is Extract<SimulatorTraceEntry, { kind: 'node' }> => entry.kind === 'node'
    );
  return ahead === undefined ? undefined : { source: stop.nodeId, target: ahead.nodeId };
}

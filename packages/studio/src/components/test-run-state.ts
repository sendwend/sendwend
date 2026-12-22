import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeIR, WorkflowIR } from 'sendwend';
import type { SimulatorTraceEntry } from 'sendwend/testing';
import { studioPost } from '../app/studio';
import type { TestRunRequest, TestRunResult } from '../server/test-run';
import { conditionLabel } from './layout';
import { findNode } from './template-refs';
import type { CanvasRun, RunMarkTone } from './workflow-canvas';

/**
 * A workflow's test run, held once for the page: the panel on the right (who walks it, the
 * timeline) and the details beside a canvas node (where that node went, and the switch to send it
 * the other way) read and change the same run, so the two never disagree.
 */

export type Overrides = Record<string, number | boolean | string>;
export type OverrideValue = Overrides[string];

export interface TestRunForm {
  who: string;
  profile: string;
  payload: string;
}

interface Saved {
  form: TestRunForm;
  request: TestRunRequest | null;
  /** Counts the Run presses: an unchanged request run again is a new run, not a cached one. */
  run?: number;
}

const STORE_KEY = 'sendwend-studio:test-run';
export const RECIPIENT_KEY = 'sendwend-studio-test-recipient';

const EMPTY: TestRunForm = { who: '', profile: '', payload: '' };

function load(workflowId: string): Saved {
  if (typeof sessionStorage === 'undefined') return { form: EMPTY, request: null };
  try {
    const raw = sessionStorage.getItem(`${STORE_KEY}:${workflowId}`);
    if (raw !== null) return JSON.parse(raw) as Saved;
  } catch {
    /* A stored run that no longer parses is just forgotten. */
  }
  const who = localStorage.getItem(RECIPIENT_KEY) ?? '';
  return { form: { ...EMPTY, who }, request: null };
}

function save(workflowId: string, saved: Saved): void {
  sessionStorage.setItem(`${STORE_KEY}:${workflowId}`, JSON.stringify(saved));
}

/** JSON object text, or undefined when blank; throws on anything else. */
function parseObject(text: string): Record<string, unknown> | undefined {
  if (text.trim() === '') return undefined;
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not an object');
  }
  return value as Record<string, unknown>;
}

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

/** The node types whose way can be forced. */
export const DECIDES: ReadonlySet<NodeIR['type']> = new Set([
  'branch',
  'filter',
  'wait_until',
  'cohort',
]);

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
          label:
            branchCase.label ??
            conditionLabel(branchCase.condition, t('testRun.case', { n: index + 1 })),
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

/** The canvas's picture of a run: the ids it reached, in order, and a pill on each. */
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

/** What one node did in the run, for its details beside the canvas. */
export interface NodeRun {
  /** When the run first got there, or undefined if it never did. */
  at?: string | undefined;
  decision?: Extract<SimulatorTraceEntry, { kind: 'decision' }> | undefined;
  message?: Extract<SimulatorTraceEntry, { kind: 'message' }> | undefined;
  skipped?: Extract<SimulatorTraceEntry, { kind: 'skipped' }> | undefined;
  /** What it is forced to, if anything. */
  forced?: OverrideValue | undefined;
}

export function nodeRun(result: TestRunResult, overrides: Overrides, nodeId: string): NodeRun {
  const run: NodeRun = {};
  for (const entry of result.trace) {
    if (!('nodeId' in entry) || entry.nodeId !== nodeId) continue;
    if (entry.kind === 'node') run.at ??= offsetLabel(entry.at - result.startAt);
    else if (entry.kind === 'decision') run.decision ??= entry;
    else if (entry.kind === 'message') run.message ??= entry;
    else if (entry.kind === 'skipped') run.skipped ??= entry;
  }
  if (Object.hasOwn(overrides, nodeId)) run.forced = overrides[nodeId];
  return run;
}

export type TestRun = ReturnType<typeof useTestRun>;

/**
 * The page's test run. `ir` may be missing while the route resolves; nothing runs until it is
 * there and `enabled` (the panel is open).
 */
export function useTestRun(workflowId: string, ir: WorkflowIR | undefined, enabled: boolean) {
  const { t } = useTranslation();
  const [saved, setSaved] = useState<Saved>(() => load(workflowId));
  const [formError, setFormError] = useState<string | undefined>();
  /* Forced choices an edit to the workflow made stale, said once and then forgotten. */
  const [dropped, setDropped] = useState(0);
  const { form, request } = saved;
  const overrides: Overrides = useMemo(() => request?.overrides ?? {}, [request]);

  const update = useCallback(
    (next: Saved) => {
      setSaved(next);
      save(workflowId, next);
    },
    [workflowId]
  );

  /* Saved over the workflow: overrides that no longer fit are dropped before the next run. */
  useEffect(() => {
    if (ir === undefined || request === null) return;
    const kept = fittingOverrides(ir, overrides);
    const lost = Object.keys(overrides).length - Object.keys(kept).length;
    if (lost === 0) return;
    setDropped(lost);
    const { overrides: _stale, ...rest } = request;
    update({
      ...saved,
      request: Object.keys(kept).length === 0 ? rest : { ...rest, overrides: kept },
    });
    // Only a new version of the workflow is checked
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [ir?.contentHash]);

  /*
   * Keyed on the workflow's content hash as well: save the file, the IR changes, and the same
   * person walks the new version.
   */
  const query = useQuery({
    queryKey: ['test-run', workflowId, ir?.contentHash, request, saved.run ?? 0],
    queryFn: () => studioPost<TestRunResult>('/__studio/test-send/workflow', request),
    enabled: enabled && ir !== undefined && request !== null,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    placeholderData: keepPreviousData,
  });
  const result = request === null || !enabled ? undefined : query.data;

  const submit = (nextOverrides: Overrides = overrides) => {
    let profile: Record<string, unknown> | undefined;
    let payload: Record<string, unknown> | undefined;
    try {
      profile = parseObject(form.profile);
    } catch {
      setFormError(t('testRun.badProfile'));
      return;
    }
    try {
      payload = parseObject(form.payload);
    } catch {
      setFormError(t('testRun.badPayload'));
      return;
    }
    setFormError(undefined);
    setDropped(0);
    if (form.who.includes('@')) localStorage.setItem(RECIPIENT_KEY, form.who.trim());
    update({
      form,
      run: (saved.run ?? 0) + 1,
      request: {
        workflow: workflowId,
        ...(form.who.trim() === '' ? {} : { who: form.who.trim() }),
        ...(profile === undefined ? {} : { profile }),
        ...(payload === undefined ? {} : { payload }),
        ...(Object.keys(nextOverrides).length === 0 ? {} : { overrides: nextOverrides }),
      },
    });
  };

  /** Send `nodeId` the way `value` says, or back to deciding from the data when undefined. */
  const force = (nodeId: string, value: OverrideValue | undefined) => {
    const next = { ...overrides };
    if (value === undefined) delete next[nodeId];
    else next[nodeId] = value;
    submit(next);
  };

  const canvas = useMemo(
    () =>
      ir === undefined || result === undefined ? undefined : canvasRun(ir, result, overrides, t),
    [ir, result, overrides, t]
  );

  return {
    form,
    setForm: (next: TestRunForm) => setSaved({ ...saved, form: next }),
    formError,
    dropped,
    query,
    result,
    overrides,
    submit,
    force,
    canvas,
    nodeRun: (nodeId: string) =>
      result === undefined ? undefined : nodeRun(result, overrides, nodeId),
  };
}

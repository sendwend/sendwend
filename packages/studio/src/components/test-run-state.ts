import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeIR, WorkflowIR } from 'sendwend';
import type { SimulatorTraceEntry } from 'sendwend/testing';
import { studioPost } from '../app/studio';
import type { TestRunRequest, TestRunResult, TestRunStart } from '../server/test-run';
import { conditionLabel, groupsOf } from './layout';
import { findNode } from './template-refs';
import { type LiveSend, liveSend } from './test-run-live';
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
  /** The person the Find step found, and what they start with. */
  found?: TestRunStart;
  /** How many steps of the run are shown so far. */
  shown?: number;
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

export type TestRun = ReturnType<typeof useTestRun>;

/**
 * The page's test run. `ir` may be missing while the route resolves; nothing runs until it is
 * there and `enabled` (the panel is open).
 *
 * Three moves, as in PostHog's workflow test: find the person (their profile and trigger event
 * come back filled in, to read or change), start, then walk the run a step at a time with the
 * canvas following, or show it to the end. The journey itself runs whole on the virtual clock, so
 * a step is instant and waits cost nothing; walking only reveals it.
 */
/** How long each step of a played walk stays before the next; a choice or a message, longer. */
const STEP_MS = 1000;
const READ_MS = 1800;

function prefersReducedMotion(): boolean {
  /* Not there outside a browser, as in tests. */
  const media = globalThis.matchMedia as typeof matchMedia | undefined;
  return media?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function useTestRun(
  workflowId: string,
  ir: WorkflowIR | undefined,
  enabled: boolean,
  onStep: (nodeId: string) => void
) {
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

  /* Find: who the run starts from, with their profile and trigger event filled in. */
  const finding = useMutation({
    mutationFn: (who: string) =>
      studioPost<TestRunStart>('/__studio/test-send/workflow/person', {
        workflow: workflowId,
        ...(who === '' ? {} : { who }),
      }),
    onSuccess: (start, who) => {
      if (who.includes('@')) localStorage.setItem(RECIPIENT_KEY, who);
      setFormError(undefined);
      /* Someone else now: real sending is asked for again, never carried over to them. */
      setPlaying(false);
      setLive(false);
      update({
        ...saved,
        found: start,
        form: {
          who,
          profile: JSON.stringify(start.person.profile, null, 2),
          payload: start.event === undefined ? '' : JSON.stringify(start.payload, null, 2),
        },
        request: null,
      });
    },
  });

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

  const steps = useMemo(
    () => (ir === undefined || result === undefined ? [] : stepIndexes(ir, result.trace)),
    [ir, result]
  );
  /* How many steps are shown; a run walked to the end shows them all. */
  const shown = Math.min(saved.shown ?? 1, Math.max(steps.length, 1));
  const atEnd = result !== undefined && shown >= steps.length;

  /* Run to end plays the walk a step at a time; with `live` on, each message it reaches is sent. */
  const [playing, setPlaying] = useState(false);
  const [live, setLive] = useState(false);
  const [sends, setSends] = useState<Record<number, LiveSend>>({});
  const [sending, setSending] = useState(false);

  const submit = (nextOverrides: Overrides = overrides, keepShown = false) => {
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
    /* A new run stops the playback; what was sent stays sent, and is never sent again by itself. */
    setPlaying(false);
    setSends({});
    /* A fresh start goes back to the trigger, on the canvas as in the steps. */
    if (!keepShown) onStep('__trigger');
    update({
      ...saved,
      run: (saved.run ?? 0) + 1,
      shown: keepShown ? shown : 1,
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
    /* The walk stays where it was: the steps after it are the ones that change. */
    submit(next, true);
  };

  const showSteps = (count: number) => {
    const next = Math.min(count, steps.length);
    update({ ...saved, shown: next });
    const nodeId = result === undefined ? undefined : stepNode(result.trace[steps[next - 1] ?? -1]);
    if (nodeId !== undefined) onStep(nodeId);
  };

  /** Show up to `count` steps, sending for real each message among them when `live` is on. */
  const advance = (count: number) => {
    const from = shown;
    const to = Math.min(count, steps.length);
    showSteps(to);
    if (!live || result === undefined) return;
    const messages = steps
      .slice(from, to)
      .filter((index) => result.trace[index]?.kind === 'message');
    if (messages.length === 0) return;
    setSending(true);
    void (async () => {
      try {
        for (const index of messages) {
          const entry = result.trace[index] as SimulatorTraceEntry | undefined;
          if (entry?.kind !== 'message') continue;
          setSends((all) => ({ ...all, [index]: { state: 'sending' } }));
          const outcome = await liveSend(entry.message, request?.who);
          setSends((all) => ({ ...all, [index]: outcome }));
        }
      } finally {
        setSending(false);
      }
    })();
  };

  /* One step per beat while playing; a send in flight holds the next step until it is answered. */
  useEffect(() => {
    if (!playing) return;
    if (atEnd || !enabled) {
      setPlaying(false);
      return;
    }
    if (sending) return;
    const kind =
      result === undefined
        ? undefined
        : (result.trace[steps[shown - 1] ?? -1] as SimulatorTraceEntry | undefined)?.kind;
    const wait = kind === 'decision' || kind === 'message' ? READ_MS : STEP_MS;
    const timer = setTimeout(() => advance(shown + 1), wait);
    return () => clearTimeout(timer);
    // Each beat is scheduled from the render that shows the step before it
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, shown, sending, atEnd, enabled]);

  /* Where the run's email goes, as the send will take it: its own recipient, else who was found. */
  const liveTo = useMemo(() => {
    for (const entry of result?.trace ?? []) {
      if (
        entry.kind === 'message' &&
        entry.message.channel === 'email' &&
        entry.message.recipient !== undefined
      )
        return entry.message.recipient;
    }
    return request?.who;
  }, [result, request]);

  const play = () => {
    /* Without motion, and with nothing to send, the end is shown at once. */
    if (!live && prefersReducedMotion()) advance(steps.length);
    else setPlaying(true);
  };

  /* The canvas shows the run as far as it has been walked. */
  const canvas = useMemo(() => {
    if (ir === undefined || result === undefined) return undefined;
    if (atEnd) return canvasRun(ir, result, overrides, t);
    const last = steps[shown - 1] ?? 0;
    /* Stopped on a decision that forks: light the arm it takes, not yet the card it leads to. */
    const stop = result.trace[last] as SimulatorTraceEntry | undefined;
    let next: CanvasRun['next'];
    if (stop?.kind === 'decision') {
      const node = findNode(ir, stop.nodeId);
      const groups = node === undefined ? null : groupsOf(node);
      const index =
        node === undefined || groups === null
          ? -1
          : node.type === 'branch'
            ? stop.value === -1
              ? groups.length - 1
              : Number(stop.value)
            : node.type === 'cohort'
              ? node.arms.findIndex((arm) => arm.name === stop.value)
              : node.type === 'wait_until'
                ? stop.value === true
                  ? 0
                  : 1
                : -1;
      const label = groups?.[index]?.label;
      if (label !== undefined) next = { source: stop.nodeId, label };
      else {
        /* No fork (a wait that carries on either way): the line to where the run goes next. */
        const ahead = result.trace
          .slice(last + 1)
          .find(
            (entry): entry is Extract<SimulatorTraceEntry, { kind: 'node' }> =>
              entry.kind === 'node'
          );
        if (ahead !== undefined) next = { source: stop.nodeId, target: ahead.nodeId };
      }
    }
    const walked: TestRunResult = {
      ...result,
      ok: true,
      finalNow: result.startAt,
      outcome: { status: 'running' },
      trace: result.trace.slice(0, last + 1),
    };
    return { ...canvasRun(ir, walked, overrides, t), next };
  }, [ir, result, overrides, t, atEnd, steps, shown]);

  return {
    form,
    setForm: (next: TestRunForm) => setSaved({ ...saved, form: next }),
    formError,
    dropped,
    finding,
    found: saved.found,
    query,
    result,
    overrides,
    submit,
    force,
    canvas,
    steps,
    shown,
    atEnd,
    next: () => {
      if (!sending) advance(shown + 1);
    },
    playing,
    play,
    pause: () => setPlaying(false),
    /** Straight to the end, sending nothing more. */
    skip: () => {
      setPlaying(false);
      showSteps(steps.length);
    },
    live,
    setLive: (on: boolean) => {
      if (!on) setPlaying(false);
      setLive(on);
    },
    sends,
    sending,
    liveTo,
  };
}

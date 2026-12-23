import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowIR } from 'sendwend';
import type { TestRunRequest, TestRunResult, TestRunStart } from '../../server/test-run';
import { studioPost } from '../../utils/studio-client';
import { rememberRecipient, storedRecipient } from '../test-recipient';
import {
  type OverrideValue,
  type Overrides,
  canvasRun,
  fittingOverrides,
  stepIndexes,
  stepNode,
  walkedCanvasRun,
} from './model';
import { useWalk } from './use-walk';

/**
 * A workflow's test run, held once for the page: the panel on the right and the canvas read and
 * change the same run, so the two never disagree.
 *
 * Three moves, as in PostHog's workflow test: find the person (their profile and trigger event
 * come back filled in, to read or change), start, then walk the run a step at a time with the
 * canvas following, or play it to the end. The journey itself runs whole on the dev server's
 * virtual clock (server/test-run.ts), so a step is instant and waits cost nothing; walking only
 * reveals it. Walking and sending for real are `useWalk`'s.
 */

export interface TestRunForm {
  who: string;
  profile: string;
  payload: string;
}

/** What survives a reload, per workflow, in this tab. */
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
const EMPTY: TestRunForm = { who: '', profile: '', payload: '' };

function load(workflowId: string): Saved {
  if (typeof sessionStorage === 'undefined') return { form: EMPTY, request: null };
  try {
    const raw = sessionStorage.getItem(`${STORE_KEY}:${workflowId}`);
    if (raw !== null) return JSON.parse(raw) as Saved;
  } catch {
    /* A stored run that no longer parses is just forgotten. */
  }
  return { form: { ...EMPTY, who: storedRecipient() }, request: null };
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

export type TestRun = ReturnType<typeof useTestRun>;

/**
 * The page's test run. `ir` may be missing while the route resolves; nothing runs until it is
 * there and `enabled` (the panel is open). `onStep` is told each node the walk reaches.
 */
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

  /** Show the first `count` steps, and bring the last one's node into view. */
  const show = (count: number) => {
    const next = Math.min(count, steps.length);
    update({ ...saved, shown: next });
    const nodeId = result === undefined ? undefined : stepNode(result.trace[steps[next - 1] ?? -1]);
    if (nodeId !== undefined) onStep(nodeId);
  };

  const walk = useWalk({ result, steps, shown, atEnd, enabled, who: request?.who, show });

  /* Find: who the run starts from, with their profile and trigger event filled in. */
  const finding = useMutation({
    mutationFn: (who: string) =>
      studioPost<TestRunStart>('/__studio/test-send/workflow/person', {
        workflow: workflowId,
        ...(who === '' ? {} : { who }),
      }),
    onSuccess: (start, who) => {
      if (who.includes('@')) rememberRecipient(who);
      setFormError(undefined);
      /* Someone else now: real sending is asked for again, never carried over to them. */
      walk.reset();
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

  /** Run again with what the form says; `keepShown` stays on the step the walk is at. */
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
    walk.stop();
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

  /* The canvas shows the run as far as it has been walked. */
  const canvas = useMemo(() => {
    if (ir === undefined || result === undefined) return undefined;
    return atEnd
      ? canvasRun(ir, result, overrides, t)
      : walkedCanvasRun(ir, result, overrides, steps[shown - 1] ?? 0, t);
  }, [ir, result, overrides, t, atEnd, steps, shown]);

  return {
    form,
    /* Kept in memory while typed; saved with the next run. */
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
    ...walk.controls,
  };
}

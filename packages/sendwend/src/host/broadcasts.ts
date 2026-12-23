import { collectConditionRefs } from '../dsl/bundle';
import type { BundleIR, ConditionIR, WorkflowIR } from '../ir';
import { countBroadcastAudience } from '../store/audience';
import type { BroadcastRevision, BroadcastRun, JourneyStore } from '../store/index';

/**
 * Broadcasts (`broadcast()`) by API: preview the audience, launch it now or later,
 * follow it, cancel it. A launch is a date trigger's run: the scheduled sweep fans it out page
 * by page, and the entry ledger starts each person once per launch.
 */

/** How far the audience may have moved between the preview and the launch: a tenth of it. */
const AUDIENCE_TOLERANCE = 0.1;

/** How far ahead a launch may be scheduled. */
const MAX_SCHEDULE_MS = 90 * 24 * 60 * 60 * 1000;
/** How far in the past an `at` may be and still mean now: the caller's clock may be behind. */
const PAST_SKEW_MS = 5 * 60 * 1000;

export type BroadcastErrorCode =
  | 'broadcast_not_found'
  | 'not_supported'
  | 'invalid_request'
  | 'audience_changed'
  | 'launch_time_taken'
  | 'broadcast_running'
  | 'broadcast_changed'
  | 'no_launch_under_way';

export interface BroadcastAnswer {
  status: number;
  body: Record<string, unknown>;
}

const refuse = (
  status: number,
  code: BroadcastErrorCode,
  error: string,
  extra: Record<string, unknown> = {}
): BroadcastAnswer => ({ status, body: { error, code, ...extra } });

/** Where a launch stands: its status said in a word, and its counts. */
export function describeRun(run: BroadcastRun, now: number): Record<string, unknown> {
  const status =
    // Superseded: a deploy changed the audience it was confirmed for
    run.skipped === 'canceled' || run.skipped === 'superseded'
      ? 'canceled'
      : run.skipped !== undefined
        ? 'missed'
        : run.finishedAt !== undefined
          ? 'done'
          : run.at > now
            ? 'scheduled'
            : 'sending';
  return {
    at: new Date(run.at).toISOString(),
    status,
    // Who ended it: a cancel, or a deploy that changed its audience or took it out
    ...(run.skipped === 'superseded' ? { canceledBy: 'deploy' } : {}),
    entered: run.entered,
    ...(run.finishedAt === undefined ? {} : { finishedAt: new Date(run.finishedAt).toISOString() }),
  };
}

/** The deployed, running workflow `id`, if it is a broadcast. */
function broadcastOf(bundle: BundleIR | undefined, id: string): BroadcastWorkflow | undefined {
  const workflow = bundle?.workflows.find((w) => w.id === id);
  if (workflow === undefined || workflow.status !== undefined) return undefined;
  if (workflow.trigger.type !== 'broadcast') return undefined;
  return workflow as BroadcastWorkflow;
}

type BroadcastWorkflow = WorkflowIR & {
  trigger: { type: 'broadcast'; filter?: ConditionIR | undefined };
};

/** The workflow and every segment its filter reads, directly or through another segment. */
function revisionOf(bundle: BundleIR, workflow: BroadcastWorkflow): BroadcastRevision {
  const byId = new Map(bundle.segments.map((segment) => [segment.id, segment]));
  const pending = new Set<string>();
  if (workflow.trigger.filter !== undefined) collectConditionRefs(workflow.trigger.filter, pending);
  // No prototype: a segment may be named `constructor` or `__proto__`
  const segments = Object.create(null) as Record<string, string>;
  for (const id of pending) {
    const segment = byId.get(id);
    if (segment === undefined || Object.hasOwn(segments, id)) continue;
    segments[id] = segment.contentHash;
    // A Set visits what is added while it is iterated
    collectConditionRefs(segment.condition, pending);
  }
  return { hash: workflow.contentHash, segments };
}

const notFound = (id: string) =>
  refuse(404, 'broadcast_not_found', `'${id}' is not a deployed broadcast`);

/** `POST /broadcasts/:id/preview`: how many people a launch now would reach. */
export async function previewBroadcast(
  id: string,
  bundle: BundleIR | undefined,
  store: JourneyStore,
  now = Date.now()
): Promise<BroadcastAnswer> {
  const workflow = broadcastOf(bundle, id);
  if (workflow === undefined) return notFound(id);
  const audience = await countBroadcastAudience(store, workflow.trigger.filter, now);
  return { status: 200, body: { id, audience } };
}

/**
 * The launch time a request names: epoch milliseconds or an ISO string; now when absent or a
 * few minutes past (clock skew). `past` for an earlier time: a mistyped date must not launch to
 * the whole audience at once.
 */
function launchTime(value: unknown, now: number): number | 'invalid' | 'too_far' | 'past' {
  if (value === undefined) return now;
  const at =
    typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(at)) return 'invalid';
  if (at - now > MAX_SCHEDULE_MS) return 'too_far';
  if (now - at > PAST_SKEW_MS) return 'past';
  return Math.max(at, now);
}

/**
 * `POST /broadcasts/:id/launch` `{ confirm, at? }`: `confirm` is the audience the preview gave,
 * and the launch is refused when the audience now differs from it by more than a tenth, so a
 * filter that went wrong since the preview cannot reach many more people than were agreed to.
 */
export async function launchBroadcast(
  id: string,
  body: Record<string, unknown>,
  bundle: BundleIR | undefined,
  store: JourneyStore,
  now = Date.now()
): Promise<BroadcastAnswer> {
  const launch = store.launchBroadcast?.bind(store);
  if (launch === undefined) return refuse(501, 'not_supported', 'this store serves no broadcasts');
  const unknown = Object.keys(body).filter((key) => key !== 'confirm' && key !== 'at');
  if (unknown.length > 0) {
    return refuse(400, 'invalid_request', `'${unknown[0]}' is not a field of this request`);
  }
  const { confirm } = body;
  if (typeof confirm !== 'number' || !Number.isInteger(confirm) || confirm < 0) {
    return refuse(
      400,
      'invalid_request',
      'confirm must be the audience the preview gave (a whole number)'
    );
  }
  const at = launchTime(body.at, now);
  if (at === 'invalid') {
    return refuse(400, 'invalid_request', 'at must be a time (epoch milliseconds or ISO 8601)');
  }
  if (at === 'too_far') {
    return refuse(400, 'invalid_request', 'at may be at most 90 days ahead');
  }
  if (at === 'past') {
    return refuse(
      400,
      'invalid_request',
      'at is in the past: leave it out to launch now, or name a time ahead'
    );
  }
  const workflow = broadcastOf(bundle, id);
  if (bundle === undefined || workflow === undefined) return notFound(id);
  const audience = await countBroadcastAudience(store, workflow.trigger.filter, now);
  if (Math.abs(audience - confirm) > Math.ceil(confirm * AUDIENCE_TOLERANCE)) {
    return refuse(
      409,
      'audience_changed',
      `the audience is ${audience} now, not the ${confirm} confirmed: preview again`,
      { audience }
    );
  }
  const outcome = await launch(id, revisionOf(bundle, workflow), at);
  if (outcome === 'not_deployed') return notFound(id);
  if (outcome === 'changed') {
    return refuse(
      409,
      'broadcast_changed',
      `'${id}' was deployed again since this audience was counted: preview again`
    );
  }
  if (outcome === 'taken') {
    return refuse(
      409,
      'launch_time_taken',
      `an earlier launch of '${id}' had this time: name another one`
    );
  }
  if (outcome === 'running') {
    return refuse(409, 'broadcast_running', `a launch of '${id}' is under way: cancel it first`);
  }
  return { status: 200, body: { id, audience, run: describeRun(launched(at), now) } };
}

const launched = (at: number): BroadcastRun => ({
  at,
  entered: 0,
  finishedAt: undefined,
  skipped: undefined,
});

/** `GET /broadcasts/:id`: every launch, latest first. */
export async function broadcastStatus(
  id: string,
  bundle: BundleIR | undefined,
  store: JourneyStore,
  now = Date.now()
): Promise<BroadcastAnswer> {
  const runs = store.broadcastRuns?.bind(store);
  if (runs === undefined) return refuse(501, 'not_supported', 'this store serves no broadcasts');
  if (broadcastOf(bundle, id) === undefined) return notFound(id);
  return {
    status: 200,
    body: { id, runs: (await runs(id)).map((run) => describeRun(run, now)) },
  };
}

/** `POST /broadcasts/:id/cancel`: the launch under way stops; journeys already started run on. */
export async function cancelBroadcast(
  id: string,
  bundle: BundleIR | undefined,
  store: JourneyStore,
  now = Date.now()
): Promise<BroadcastAnswer> {
  const cancel = store.cancelBroadcast?.bind(store);
  if (cancel === undefined) return refuse(501, 'not_supported', 'this store serves no broadcasts');
  if (broadcastOf(bundle, id) === undefined) return notFound(id);
  const run = await cancel(id, now);
  if (run === undefined) {
    return refuse(404, 'no_launch_under_way', `no launch of '${id}' is scheduled or sending`);
  }
  return { status: 200, body: { id, run: describeRun(run, now) } };
}

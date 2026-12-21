import { USER_ID_PROPERTY } from '../condition/compile';
import type { JourneyConfig } from '../config';
import { murmur3 } from '../engine/bucket';
import { DEVICES_UPDATED_EVENT, profileUpdatedEvent } from '../engine/condition';
import { RECIPIENT_PROPERTY } from '../engine/recipient';
import { semanticHash } from '../hash';
import {
  type InFlightProblem,
  checkInFlight,
  describeInFlight,
  pinnedWorkflows,
} from '../inflight';
import { BundleIR, type ReentryIR, type TriggerIR } from '../ir';
import { isMessageId } from '../reporting/tracking';
import {
  type BundleVersion,
  type DateCandidate,
  type JourneyStore,
  type OwedStart,
  type ProfileProps,
  SchemaMismatchError,
  type SegmentChanges,
  type SubjectIds,
  SubjectMergedError,
  type SuppressionChange,
  UserErasedError,
} from '../store/index';
import {
  InstanceNotFoundError,
  type JourneyEnv,
  type JourneyParams,
  WAKE_EVENT_TYPE,
  type WorkflowInstanceLike,
} from './platform';

/**
 * Ingest: what the host does with what comes in, HTTP aside (that is `http.ts`). An incoming
 * event does four things: it is stored, it wakes waiting instances, it is matched against event
 * triggers, and it re-evaluates segment-trigger membership. An identify merges a profile, which
 * wakes the waits on the properties it patched and re-evaluates segment triggers too. Plus
 * devices, subscriptions, erasure, the segment sweep and bundle deploys.
 *
 * Storage goes through a JourneyStore; every entry point takes the one the host opened.
 */

/**
 * The fast answer for a user with an erasure tombstone (being erased, or erased for good): every
 * ingest-side entry point starts here and does no work for them. The gate itself is the store's
 * conditional write, which throws the same error when the tombstone lands after this check.
 */
async function refuseIfErased(store: JourneyStore, subject: string): Promise<void> {
  if ((await store.erasureState(subject)) !== 'none') throw new UserErasedError(subject);
}

/**
 * The largest payload an event may carry, as UTF-8 bytes of its JSON. A triggering event's
 * payload rides in the instance's params for the whole journey (`t.payload.x` reads it there),
 * and the runtimes cap those: Cloudflare Workflows at 1 MiB, and a batch arriving through a
 * queue at 128 KiB a message. Refusing at the door, with the size in the message, replaces an
 * instance that fails to start with an error nobody traces back to one oversized event.
 */
export const MAX_EVENT_PAYLOAD_BYTES = 128 * 1024;

/** What is wrong with a payload's size, or undefined when it fits. */
export function payloadSizeError(event: string, payload: unknown): string | undefined {
  if (payload === undefined) return undefined;
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  if (bytes <= MAX_EVENT_PAYLOAD_BYTES) return undefined;
  return `event '${event}': payload is ${bytes} bytes as JSON, over the ${MAX_EVENT_PAYLOAD_BYTES}-byte limit`;
}

/** An event whose payload is over `MAX_EVENT_PAYLOAD_BYTES`: the caller's to fix, never retried into fitting. */
export class EventPayloadTooLargeError extends Error {
  override readonly name = 'EventPayloadTooLargeError';
}

export interface IngestInput {
  /** The subject the event is about (`store.resolveSubject`). */
  subject: string;
  /** Whether that subject is anonymous, when the caller knows: asked of the store otherwise. */
  anonymous?: boolean | undefined;
  event: string;
  payload?: Record<string, unknown>;
  ts?: number;
  /**
   * This occurrence's identity, and with it the idempotency of sending it.
   *
   * Only the sender can know whether two deliveries describe one occurrence or
   * two, so the engine does not decide: an id it has already stored makes the
   * second delivery a no-op. That matters because ingest is reachable from two
   * retrying callers — an HTTP client retrying a 500, and the interpreter's
   * send_event step being retried after it already committed its row — and a
   * second copy of an event silently changes every count- and window-based
   * condition that reads the log.
   *
   * Callers that retry should send an id they can reproduce. Omitting it gets
   * a fresh one, which records the event as its own occurrence.
   */
  id?: string;
}

export interface IngestResult {
  /** The occurrence's identity: the caller's `id`, or the one minted for it. */
  id: string;
  /** False when that id was already in the log: nothing was written this time. */
  stored: boolean;
  woke: number;
  started: string[];
}

export async function ingestEvent(
  env: JourneyEnv,
  input: IngestInput,
  store: JourneyStore
): Promise<IngestResult> {
  if (input.event.startsWith('$')) {
    throw new Error(`event name '${input.event}' is reserved ('$' prefix is internal)`);
  }
  // The batch parser refuses this with a 400 first; here it guards the callers that skip it (an
  // instance's send_event, a host calling in directly), before anything is written
  const oversized = payloadSizeError(input.event, input.payload);
  if (oversized !== undefined) throw new EventPayloadTooLargeError(oversized);
  // Also reached from a running instance's send_event: an erased user's instances are stopped
  // before the erase, so one that still gets here is refused like any other writer
  await refuseIfErased(store, input.subject);
  let ts = input.ts ?? Date.now();
  let payload = input.payload ?? {};
  // No id means the sender is not claiming this is a repeat of anything, which
  // a fresh one states truthfully — unlike a key derived from the contents,
  // which would silently collapse two identical events a second apart.
  const id = input.id ?? crypto.randomUUID();

  const stored = await store.insertEvent({
    id,
    subject: input.subject,
    event: input.event,
    ts,
    payload,
  });

  if (!stored) {
    // A redelivery acts on the occurrence as it was stored, not as it arrives now. A sender
    // that repeats the id but not the `ts` (send_event, a client that stamps `now` on each
    // attempt) would otherwise derive another instance id, and the retry could not finish the
    // start the first attempt left behind: the ledger answers "duplicate" and nothing is created.
    const first = await store.storedEvent(input.subject, id);
    if (first !== undefined && first.event === input.event) {
      ts = first.ts;
      payload = first.payload;
    }
  }

  /*
   * The rest runs even for a duplicate. A retry arrives precisely because the
   * first attempt did not finish — it committed the row and then failed — so
   * returning early would strand the journeys the retry exists to start. Both
   * halves are independently idempotent: waking an instance that already moved
   * on is a no-op, and the entry ledger never enters the same event twice.
   */
  const woke = await wakeSubscribers(env, store, input.subject, [input.event]);
  const started = await startTriggeredJourneys(env, store, { ...input, payload }, id, ts);
  // Membership is about now, not about when the event happened: an old event delivered late
  // (an offline buffer, a backfill) evaluated on its own clock would move every `within` window
  // back with it, enter the user into a segment they are not in today and start its journeys
  started.push(...(await refreshSegments(env, store, input.subject, { events: [input.event] })));
  return { id, stored, woke, started };
}

/**
 * Wake every instance of the user waiting on any of `events`, once each: an instance subscribed
 * to several of them (a wait on two profile properties, patched together) gets one wake-up, and
 * the payload names the first event it matched.
 */
export async function wakeSubscribers(
  env: JourneyEnv,
  store: JourneyStore,
  subject: string,
  events: readonly string[]
): Promise<number> {
  const handles = new Map<string, string>(); // handle → the event that matched it first
  for (const event of events) {
    for (const handle of await store.findWakeHandles(subject, event)) {
      if (!handles.has(handle)) handles.set(handle, event);
    }
  }
  let woke = 0;
  for (const [handle, event] of handles) {
    let instance: WorkflowInstanceLike;
    try {
      instance = await env.JOURNEY.get(handle);
    } catch (error) {
      // Unknown instance (errored out without cleanup): drop the dangling subscription. Any
      // other failure (a database blip) keeps it: deleting would silence the wait for good
      if (error instanceof InstanceNotFoundError) await store.unsubscribe(handle);
      else console.warn(`[workflow] looking up ${handle} to wake it failed`, error);
      continue;
    }
    try {
      await instance.sendEvent({ type: WAKE_EVENT_TYPE, payload: { event } });
      woke++;
    } catch (error) {
      // Transient send failure (or an instance finishing right now): keep the
      // subscription — a later event retries it, and the wait's own timeout
      // bounds the damage. Deleting here would silence all future wake-ups.
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[workflow] waking ${handle} on ${event} failed: ${message}`);
    }
  }
  return woke;
}

async function startTriggeredJourneys(
  env: JourneyEnv,
  store: JourneyStore,
  input: IngestInput & { payload: Record<string, unknown> },
  /** The event's id: the occurrence a redelivery repeats, so it enters at most once. */
  occurrence: string,
  ts: number
): Promise<string[]> {
  const started: string[] = [];
  let anonymous = input.anonymous;
  for (const route of await store.findTriggers(input.event)) {
    // An anonymous subject (a device nobody has logged in on) enters only where the workflow
    // asked for them
    if (!route.visitors && (anonymous ??= (await store.userIdOf(input.subject)) === undefined)) {
      continue;
    }

    // The payload gate (`where`) and the profile gate (`filter`), in one statement
    if (route.where !== null || route.filter !== null) {
      const passes = await store.conditionHolds({
        subject: input.subject,
        now: ts,
        condition: route.filter ?? undefined,
        where: route.where === null ? undefined : { where: route.where, payload: input.payload },
      });
      if (!passes) continue;
    }

    const { instanceId } = await startJourney(env, store, route, input.subject, ts, occurrence, {
      event: input.event,
      payload: input.payload,
      ts,
    });
    if (instanceId !== null) started.push(instanceId);
  }
  return started;
}

/**
 * Segment membership after a write about the user: the store evaluates, in one statement under
 * the user's lock, the segments the write can move (and every segment for a user it has never
 * evaluated), and records each entry with the starts it owes (store/segments.ts). Those starts
 * run here, after the commit. Time-driven changes, an inactivity segment turning true by the
 * clock alone, are the sweep's (`sweepSegments`). Membership is about now: an old event
 * delivered late is evaluated on today's clock.
 */
export async function refreshSegments(
  env: JourneyEnv,
  store: JourneyStore,
  subject: string,
  changes: SegmentChanges,
  now = Date.now()
): Promise<string[]> {
  // Segments are about users: the engine leaves an anonymous subject out
  const { owed } = await store.segments.refresh(subject, changes, now);
  return runOwedStarts(env, store, owed, now);
}

/**
 * The starts segment entries owe, each through the entry ledger (`startJourney`), so a retried
 * or concurrent attempt cannot run a journey twice. A start is crossed off once its instance is
 * known to exist or the re-entry policy refused it; otherwise it is put off and the sweep tries
 * it again (`segment_start.next_attempt_at`). A failure is logged, not thrown: the membership
 * and the start it owes are committed, and the outbox is what retries it.
 */
export async function runOwedStarts(
  env: JourneyEnv,
  store: JourneyStore,
  owed: readonly OwedStart[],
  now = Date.now()
): Promise<string[]> {
  if (owed.length === 0) return [];
  const routes = new Map(
    (await store.listSegmentTriggers()).map((route) => [
      `${route.segment}\u0000${route.workflow}`,
      route,
    ])
  );
  const started: string[] = [];
  for (const start of owed) {
    const route = routes.get(`${start.segment}\u0000${start.workflow}`);
    try {
      // The route went away with a deploy: nothing is owed any more
      if (route === undefined) {
        await store.segments.completeStart(start);
        continue;
      }
      // The entry's own occurrence and time: every retry is the same instance id
      const occurrence = `$segment:${start.segment}:${start.occurrence}`;
      const { instanceId, outcome } = await startJourney(
        env,
        store,
        route,
        start.subject,
        start.since,
        occurrence,
        { event: '$segment_entry', payload: { segment: start.segment } }
      );
      if (instanceId !== null) started.push(instanceId);
      // A duplicate means another attempt of this occurrence holds the entry, one whose create
      // may still fail and roll the entry back: crossed off only once it is known to have started
      if (
        instanceId !== null ||
        outcome === 'refused' ||
        (await entryStarted(env, store, route.workflow, start.subject, occurrence))
      ) {
        await store.segments.completeStart(start);
      } else {
        await store.segments.deferStart(start, now);
      }
    } catch (error) {
      console.warn(
        `[workflow] starting ${start.workflow} for ${start.subject} on entering ${start.segment} failed`,
        error
      );
      try {
        await store.segments.deferStart(start, now);
      } catch {
        // Its next_attempt_at stands: the sweep tries it then
      }
    }
  }
  return started;
}

export interface SweepResult {
  /** Users the evaluator looked at: those whose membership may have changed, not everyone. */
  evaluated: number;
  /** Journeys the segments' entries started. */
  started: string[];
  /**
   * Each deployed segment's size, recorded when a pass ends: empty while one is still under way
   * (and when the store keeps no reporting).
   */
  sizes: { segment: string; size: number }[];
  /**
   * Whether the pass over the segments has been through every user. False when this sweep ran
   * out of time: the pass is kept in the store and the next sweep carries on from there.
   */
  finished: boolean;
  /** The date triggers this sweep worked on: how many journeys it started for each, and whether the fan-out is over. */
  dates: DateFanout[];
}

/** What one sweep did for one date trigger. */
export interface DateFanout {
  workflow: string;
  /** The trigger's time, epoch milliseconds. */
  at: number;
  /** Journeys this sweep started for it. */
  entered: number;
  /** Whether every user has been gone through; false when the next sweep continues. */
  finished: boolean;
}

/**
 * How long an entry may wait for its runner's admission before maintenance looks for its
 * instance. A create takes well under a second and a queued instance is found by `get`, so this
 * only has to outlast a create still in flight — generously, since a wrong call fails a journey.
 */
export const LOST_START_AFTER_MS = 15 * 60 * 1000;

/** Entries one maintenance run examines, oldest first; the next run takes the rest. */
const LOST_START_BATCH = 25;

/**
 * Starts lost between the entry and the platform's create — the Worker cut off there, or a
 * create that failed with its rollback failing too — leave a `running` entry nothing will ever
 * admit, and as a running entry it would block re-entry for good. An instance that
 * ended before admitting itself leaves the same. An entry old enough, unadmitted, whose instance
 * the runtime does not know or reports ended, is marked `failed`: it blocks
 * nothing, and a retry of its occurrence reclaims it. Nothing of such an instance ran, since admission precedes its first effect. Platform-neutral:
 * on AWS a planned start is always known to `get` (its registry row), and reads as ended only once
 * its retries have given up, so only a start with nothing behind it is touched.
 */
export async function failLostStarts(
  env: JourneyEnv,
  store: JourneyStore,
  now: number
): Promise<string[]> {
  const failed: string[] = [];
  for (const entry of await store.unadmittedEntries(now - LOST_START_AFTER_MS, LOST_START_BATCH)) {
    try {
      const instance = await env.JOURNEY.get(entry.instanceId);
      // Created: queued or about to admit itself, unless it ended without ever doing so
      if (!(await hasEnded(instance))) continue;
    } catch (error) {
      // Only "not found" proves the start was lost; a failed lookup proves nothing
      if (!(error instanceof InstanceNotFoundError)) continue;
    }
    if (await store.failUnadmittedEntry(entry.instanceId)) {
      failed.push(entry.instanceId);
      console.error(
        `[workflow] the start of ${entry.instanceId} (${entry.workflow}) was lost before its instance existed: marked failed, the next trigger re-enters`
      );
    }
  }
  return failed;
}

/**
 * How long after its admission an entry is left out of the lost-instance sample. No age proves
 * anything about an admitted instance — it can end a moment after admitting itself, and a long
 * wait runs for weeks — so this is not a judgment, only a filter: the freshest entries are the
 * ones most likely to still be running, and the ones a platform status may not have settled
 * for yet. Correctness rests on the lookup and the conditional update, not on the window.
 */
export const LOST_INSTANCE_AFTER_MS = 15 * 60 * 1000;

/**
 * Admitted entries one maintenance run looks up on the platform: a random sample (see
 * `JourneyStore.admittedEntries`), so every entry is reached eventually however many are
 * running, and the sweep's platform calls stay bounded.
 */
const LOST_INSTANCE_BATCH = 50;

/**
 * Instances that ended on the platform without finalizing their entry: terminated from outside
 * (the dashboard, the API), errored for good because a finalize step kept failing, or no longer
 * known to the runtime at all. The entry stays `running`, and as such would block re-entry for
 * good. Only admitted entries are looked at — an unadmitted one is
 * `failLostStarts`' — and only a terminal status, or not found, ends one: an admitted instance
 * did reach the runtime, so not found now means it finished and was evicted (as `stopInstance`
 * reads it). A lookup that fails otherwise proves nothing and leaves the entry alone. The update
 * is conditional on the entry still running under the instance id, so a run that finalized
 * between the read and the lookup keeps its own status.
 *
 * `complete` ends in `failed` too: the run's finalize step is what records the real outcome, and
 * an instance complete with its entry still running went without it, so what the journey would
 * have recorded is unknown. Platform-neutral: on AWS the adapter's own maintenance reconciles
 * these too (both writes are idempotent), and its `status` reads running through a stop's
 * drain, so nothing is failed here that the adapter would still wait for.
 */
export async function failLostInstances(
  env: JourneyEnv,
  store: JourneyStore,
  now: number
): Promise<string[]> {
  const failed: string[] = [];
  for (const entry of await store.admittedEntries(
    now - LOST_INSTANCE_AFTER_MS,
    LOST_INSTANCE_BATCH
  )) {
    let status: string;
    try {
      const instance = await env.JOURNEY.get(entry.instanceId);
      const reported = await instance.status?.();
      // Still running, or a runtime that cannot say: nothing to conclude
      if (reported === undefined || !STOPPED_STATUSES.has(reported.status)) continue;
      status = reported.status;
    } catch (error) {
      if (!(error instanceof InstanceNotFoundError)) continue;
      status = 'not found';
    }
    if (!(await store.failAdmittedEntry(entry.instanceId))) continue;
    failed.push(entry.instanceId);
    // What the finalize step would have done: the wakes dropped (left, every later event of the
    // user would poke a dead instance), the ending reported
    await store.unsubscribe(entry.instanceId);
    await store.reporting.instanceFinished({
      workflow: entry.workflow,
      instanceId: entry.instanceId,
      subject: entry.subject,
      status: 'failed',
      at: now,
    });
    console.error(
      `[workflow] ${entry.instanceId} (${entry.workflow}) ended on the platform (${status}) without finishing: marked failed, the next trigger re-enters`
    );
  }
  return failed;
}

/**
 * How long a subject merged into a user is kept after the merge, to refuse a write that was on
 * its way. A visitor who never signs in is kept for good, like a user (`store.pruneAnonymous`
 * is the host's to call).
 */
export const MERGED_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** Merged subjects one sweep forgets: the next sweep goes on. */
const MERGED_PRUNE_BATCH = 100;

/** How many users one date-trigger page fans out to: a unit of resumable work (AWS checkpoints each). */
export const SWEEP_PAGE_SIZE = 500;

/** What the host tells the sweep's upkeep. */
export interface MaintenanceOptions {
  /**
   * How long what each copy said stays in `message_content` (`contentRetentionMs(config)`);
   * 30 days when absent. With 0 none is written, and whatever is left goes.
   */
  contentRetentionMs?: number;
}

/** How long what a copy said is kept when the host names no retention: 30 days. */
export const CONTENT_RETENTION_MS = 30 * 24 * 60 * 60_000;
/** Copies whose content one sweep forgets: the next sweep goes on. */
const CONTENT_PRUNE_BATCH = 5_000;

/**
 * What the sweep does before it looks at any user: the runtime's own upkeep (AWS: unconfirmed
 * starts, executions that ended unseen), the entries whose start or instance was lost, and the
 * erasures left unfinished (an instance would not stop), merged subjects long past their merge,
 * and message content past its retention. A failure of any is logged, never
 * fatal: the sweep still runs. A user whose erasure is still pending afterwards is skipped by
 * every segment evaluation (the erasure tombstone).
 */
export async function sweepMaintenance(
  env: JourneyEnv,
  store: JourneyStore,
  options: MaintenanceOptions = {}
): Promise<void> {
  try {
    await env.JOURNEY.maintain?.();
  } catch (error) {
    console.error('[workflow] runtime maintenance failed', error);
  }
  try {
    await failLostStarts(env, store, Date.now());
  } catch (error) {
    console.error('[workflow] reclaiming lost starts failed', error);
  }
  try {
    await failLostInstances(env, store, Date.now());
  } catch (error) {
    console.error('[workflow] reclaiming lost instances failed', error);
  }
  try {
    await store.pruneMerged?.(Date.now() - MERGED_RETENTION_MS, MERGED_PRUNE_BATCH);
  } catch (error) {
    console.error('[workflow] pruning merged subjects failed', error);
  }
  try {
    const retention = options.contentRetentionMs ?? CONTENT_RETENTION_MS;
    await store.pruneMessageContent?.(Date.now() - retention, CONTENT_PRUNE_BATCH);
  } catch (error) {
    console.error('[workflow] pruning message content failed', error);
  }
  // Erasures left pending (an admitted instance would not stop, or is still draining): retried
  // until every one of them is confirmed stopped and the data is gone
  for (const subject of await store.pendingErasures()) {
    try {
      await eraseUser(env, subject, store, Date.now());
    } catch (error) {
      // Still pending: the next sweep tries again, and the rest of this one goes on
      console.error(`[workflow] erasure of ${subject} failed`, error);
    }
  }
}

/** What a journey a date trigger started names as the event that started it. */
export const DATE_TRIGGER_EVENT = '$date';

/**
 * How long after its time a date trigger may still begin. A send that no sweep picked up for a
 * day (the cron was off, the database down) is no longer the send that was scheduled: a Black
 * Friday email on Sunday is worse than none. One that has begun runs to its end however long
 * that takes.
 */
export const DATE_TRIGGER_GRACE_MS = 24 * 60 * 60_000;

/**
 * How long one sweep spends on date triggers before it leaves the rest to the next one. A
 * scheduled handler is not given unlimited time, and the fan-out is resumable by construction,
 * so stopping early costs a sweep interval and running over costs the page in flight.
 */
export const DATE_FANOUT_BUDGET_MS = 30_000;

/** Journeys started at once within a page: instance creation is the slow part, and rate-limited. */
const DATE_FANOUT_CONCURRENCY = 8;

/** One page of one date trigger's fan-out. */
export interface DatePage {
  workflow: string;
  at: number;
  /** Journeys this page started. */
  started: string[];
  /** Whether this trigger's fan-out is over (its last page, or it was given up as missed). */
  finished: boolean;
  /** A start failed: the page is kept, and the next sweep takes it again. */
  failed: boolean;
}

/**
 * One page of the earliest date trigger that is due: the next users its filter may hold for, a
 * journey started for each one it does. Undefined when nothing is due. `except` names the
 * workflows to leave alone — those whose page failed earlier in this sweep, so that one trigger
 * in trouble does not keep the others waiting behind it.
 *
 * The cursor is saved after the page, so a page cut off before that is done again — which starts
 * nothing twice: the occurrence is the trigger's time, and the entry ledger holds one entry per
 * (workflow, user, occurrence). A start that fails leaves the cursor where it was, for the same
 * reason: the next sweep takes the page again and the ledger skips whoever already entered. That
 * is kept up for the grace period; past it, a user whose start still fails is passed over, or
 * one user nobody can start would hold the trigger, and every sweep, forever.
 */
export async function fanOutDatePage(
  env: JourneyEnv,
  store: JourneyStore,
  now = Date.now(),
  limit = SWEEP_PAGE_SIZE,
  except: readonly string[] = []
): Promise<DatePage | undefined> {
  const run = (await store.dueDateTriggers(now)).find((due) => !except.includes(due.workflow));
  if (run === undefined) return undefined;
  const { workflow, at } = run;
  const overdue = now - at > DATE_TRIGGER_GRACE_MS;
  if (run.after === undefined && run.entered === 0 && overdue) {
    console.warn(
      `[workflow] date trigger of '${workflow}' was due ${new Date(at).toISOString()} and no sweep ran it within a day: given up`
    );
    await store.advanceDateRun(run, { skipped: 'missed', now });
    return { workflow, at, started: [], finished: true, failed: false };
  }

  const candidates = await store.listDateCandidates({
    filter: run.filter,
    now,
    after: run.after,
    limit,
  });
  const erasing = new Set(await store.pendingErasures());
  const occurrence = `$date:${at}`;
  const started: string[] = [];
  let failed = false;
  const enter = async ({ subject }: DateCandidate): Promise<void> => {
    if (erasing.has(subject)) return;
    try {
      const { instanceId } = await startJourney(env, store, run, subject, at, occurrence, {
        event: DATE_TRIGGER_EVENT,
        payload: {},
        ts: at,
      });
      if (instanceId !== null) started.push(instanceId);
    } catch (error) {
      // Erased since the page was listed: nothing of theirs is started, and nothing is owed
      if (error instanceof UserErasedError) return;
      failed = true;
      console.error(`[workflow] date trigger of '${workflow}': start for ${subject} failed`, error);
    }
  };
  for (let i = 0; i < candidates.length; i += DATE_FANOUT_CONCURRENCY) {
    await Promise.all(candidates.slice(i, i + DATE_FANOUT_CONCURRENCY).map(enter));
  }

  // A failed start keeps the page for the next sweep — until the trigger is a day overdue
  const kept = failed && !overdue;
  if (failed && overdue) {
    console.warn(
      `[workflow] date trigger of '${workflow}': still failing a day past its time, the users of this page it could not start are passed over`
    );
  }
  const last = candidates.at(-1)?.subject;
  const finished = !kept && candidates.length < limit;
  await store.advanceDateRun(run, {
    after: kept ? undefined : last,
    entered: started.length,
    finished,
    now,
  });
  // A store that ignores `after` would hand back the same page forever: refuse to loop on it
  if (!kept && !finished && last === run.after) {
    throw new Error(`listDateCandidates did not advance past ${String(run.after)}`);
  }
  return { workflow, at, started, finished, failed: kept };
}

/**
 * The date triggers that are due, page after page, until none is left or the budget is spent. A
 * trigger whose page failed is left for the next sweep, and the others go on.
 */
export async function sweepDateTriggers(
  env: JourneyEnv,
  store: JourneyStore,
  now = Date.now(),
  budgetMs = DATE_FANOUT_BUDGET_MS
): Promise<{ started: string[]; dates: DateFanout[] }> {
  const began = Date.now();
  const started: string[] = [];
  const byRun = new Map<string, DateFanout>();
  const failed: string[] = [];
  for (;;) {
    const page = await fanOutDatePage(env, store, now, SWEEP_PAGE_SIZE, failed);
    if (page === undefined) break;
    const key = `${page.workflow}@${page.at}`;
    const fanout = byRun.get(key) ?? {
      workflow: page.workflow,
      at: page.at,
      entered: 0,
      finished: false,
    };
    fanout.entered += page.started.length;
    fanout.finished = page.finished;
    byRun.set(key, fanout);
    started.push(...page.started);
    if (page.failed) failed.push(page.workflow);
    if (Date.now() - began > budgetMs) break;
  }
  return { started, dates: [...byRun.values()] };
}

/**
 * How long one sweep spends on the segments before it leaves the rest of the pass to the next
 * one. As for the date triggers: the handler a schedule calls is not given unlimited time, and
 * the pass is kept in the store, so stopping early costs a sweep interval and nothing else.
 */
export const SWEEP_BUDGET_MS = 30_000;

/** What one sweep did of the segments. */
export interface SegmentPassSlice {
  /** (segment, user) pairs evaluated by this sweep: seeding batches and due re-checks. */
  evaluated: number;
  /** Journeys the segments' entries started in this sweep. */
  started: string[];
  /** The sizes recorded once nothing was left to do; empty until then. */
  sizes: { segment: string; size: number }[];
  /** Whether nothing is left: no seeding under way, no pair due, no start due. */
  finished: boolean;
  /** Whether it stopped for the budget alone, so calling again goes on at once. */
  more: boolean;
}

/** Owed starts one sweep step retries. */
const START_BATCH = 50;

/**
 * The segments' share of the sweep, batch after batch until nothing is left or `budgetMs` is
 * spent (0: one round of each). Each batch is one transaction under the users' locks
 * (store/segments.ts), so a sweep cut off anywhere loses at most the batch in flight, and that
 * batch done again changes nothing. Three kinds of work, in this order:
 * - seeding: a new or changed segment over every known user, recording who is in it without
 *   starting anything, then going live;
 * - re-checks: the (segment, user) pairs whose condition can have changed by the clock alone
 *   since they were last evaluated (`segment_state.recheck_at`);
 * - starts: those an entry owes that failed or were never tried (`segment_start.next_attempt_at`).
 * Every other change of membership happened on the write that caused it.
 */
export async function sweepSegmentPass(
  env: JourneyEnv,
  store: JourneyStore,
  now = Date.now(),
  budgetMs = SWEEP_BUDGET_MS
): Promise<SegmentPassSlice> {
  const began = Date.now();
  let evaluated = 0;
  const started: string[] = [];
  for (;;) {
    let progressed = false;
    const seeded = await store.segments.seed(now);
    if (seeded !== undefined) {
      evaluated += seeded.users;
      progressed = true;
    }
    const due = await store.segments.sweepDue(now);
    evaluated += due.users;
    started.push(...(await runOwedStarts(env, store, due.owed, now)));
    if (due.users > 0) progressed = true;
    const starts = await store.segments.dueStarts(now, START_BATCH);
    started.push(...(await runOwedStarts(env, store, starts, now)));
    if (starts.length > 0) progressed = true;
    if (!progressed) break;
    if (budgetMs <= 0 || Date.now() - began >= budgetMs) {
      const more = await store.segments.pending(now);
      if (more) return { evaluated, started, sizes: [], finished: false, more: true };
      break;
    }
  }
  const sizes = await store.reporting.snapshotSegments(now);
  return { evaluated, started, sizes, finished: true, more: false };
}

/**
 * The scheduled sweep: every deployed segment checked against every known user. The store narrows
 * that down in one statement per page (`listSegmentCandidates`), so a sweep with nothing to change
 * costs a few queries however many users there are, and the evaluator a journey's conditions run
 * on decides each remaining case, so a member is exactly who a journey would see in it. Membership
 * follows (joiners keep the time they joined, leavers are removed), segment triggers start the
 * journeys of whoever entered by the clock alone, and the store records each segment's size.
 * Before all that it starts the journeys of the date triggers that are due (`sweepDateTriggers`).
 *
 * One call spends a bounded time (`budgetMs` on the segments, `DATE_FANOUT_BUDGET_MS` on the
 * date triggers) and both keep their place in the store, so an audience too large for one call
 * is gone through by several: `finished` says whether the pass over the segments ended here.
 */
export async function sweepSegments(
  env: JourneyEnv,
  store: JourneyStore,
  now = Date.now(),
  budgetMs = SWEEP_BUDGET_MS,
  maintenance: MaintenanceOptions = {}
): Promise<SweepResult> {
  await sweepMaintenance(env, store, maintenance);
  // First: a date trigger is the one thing here that is late by the clock
  const dated = await sweepDateTriggers(env, store, now);
  const pass = await sweepSegmentPass(env, store, now, budgetMs);
  return {
    evaluated: pass.evaluated,
    started: [...dated.started, ...pass.started],
    sizes: pass.sizes,
    finished: pass.finished,
    dates: dated.dates,
  };
}

/**
 * Whether the occurrence's entry's start is known to have happened: the runner admitted
 * itself, the entry already ended, or the runtime knows its instance and it has not ended. An
 * unadmitted entry whose instance cannot be found, cannot be looked up right now, or ended without
 * admitting itself is not; the caller asks again.
 */
async function entryStarted(
  env: JourneyEnv,
  store: JourneyStore,
  workflow: string,
  subject: string,
  occurrence: string
): Promise<boolean> {
  const entry = await store.getEntry(workflow, subject, occurrence);
  // A failed entry is reclaimed by the occurrence's next evaluation: its start is still owed
  if (entry === undefined || entry.status === 'failed') return false;
  if (entry.admitted || entry.status !== 'running') return true;
  try {
    return !(await hasEnded(await env.JOURNEY.get(entry.instanceId)));
  } catch {
    return false;
  }
}

/**
 * Create the instance, idempotently by id, on a runtime that does not record its starts
 * (Cloudflare): a create the platform refuses because the id already exists — a concurrent
 * retry of the same start won the race — is the instance we wanted, not a failure. Rolling the
 * entry back over it would strand a running instance with no ledger row, and it would never be
 * admitted. A create whose instance the runtime cannot find failed, and throws. One refused by
 * an instance that already ended is `ended`: the id stays taken by that corpse for good, which
 * will never admit itself — taking it for the start would leave a running entry nothing ever
 * fails, and no retry of this create can ever succeed either.
 */
async function createInstance(
  env: JourneyEnv,
  id: string,
  params: JourneyParams
): Promise<'created' | 'exists' | 'ended'> {
  try {
    await env.JOURNEY.create({ id, params });
    return 'created';
  } catch (error) {
    let ended: boolean;
    try {
      ended = await hasEnded(await env.JOURNEY.get(id));
    } catch {
      // Not found, or the lookup failed too: the create's own error is the one to surface
      throw error;
    }
    return ended ? 'ended' : 'exists';
  }
}

/**
 * The occurrence's instance id is held by an instance that ended (terminated by hand, errored
 * before it finalized its entry). The start is not owed any more: the platform will refuse the
 * id forever, so throwing would fail every redelivery of the event the same way — a permanent
 * 500 for the caller, and for a queue the whole batch retried into the dead letter queue with
 * the events behind this one never stored. The entry records the failure and the caller goes on.
 */
async function overDeadInstance(
  store: JourneyStore,
  workflow: string,
  instanceId: string
): Promise<StartResult> {
  // Conditional on the entry still running unadmitted: an instance that admitted itself and
  // finalized between the caller's read and its create ended properly, and keeps its own status
  await store.failUnadmittedEntry(instanceId);
  console.warn(
    `[workflow] ${workflow}: instance ${instanceId} already ended, its occurrence is not started again`
  );
  return { instanceId: null, outcome: 'refused' };
}

/**
 * What a start attempt came to: the instance this call started (null otherwise), and why not —
 * `duplicate` when the occurrence already holds an entry (alive, or being started by another
 * attempt), `refused` when nothing of it is owed: the workflow's re-entry policy turned it away,
 * or its instance already ran and ended (`overDeadInstance`).
 */
interface StartResult {
  instanceId: string | null;
  outcome: 'started' | 'duplicate' | 'refused';
}

/** Which workflow version a start enters, as its route carries it. */
interface StartRoute {
  workflow: string;
  hash: string;
  reentry: ReentryIR;
  /** The code version whose bundle routed this start, read with the hash (see TriggerRoute). */
  version?: string | undefined;
}

/**
 * Create one journey instance behind the entry ledger, as the workflow's re-entry policy (carried
 * on the route) allows. The store's attempt is atomic, so concurrent ingests cannot enter the
 * same occurrence twice nor get past the policy together. An occurrence whose previous instance
 * is recorded as 'failed' is reclaimed rather than lost over one outage.
 */
async function startJourney(
  env: JourneyEnv,
  store: JourneyStore,
  route: StartRoute,
  subject: string,
  ts: number,
  occurrence: string,
  trigger: { event: string; payload: Record<string, unknown>; ts?: number }
): Promise<StartResult> {
  const { workflow, hash, reentry, version } = route;
  const instanceId = buildInstanceId(workflow, hash, subject, ts, occurrence);
  const userId = await store.userIdOf(subject);
  const params: JourneyParams = {
    workflowId: workflow,
    contentHash: hash,
    subject,
    ...(userId === undefined ? {} : { userId }),
    trigger,
  };
  const execution = await env.JOURNEY.plan?.({ id: instanceId, params, ts, version });

  const outcome = await store.enterJourney({
    workflow,
    subject,
    instanceId,
    hash,
    ts,
    occurrence,
    reentry,
    execution,
  });
  // The policy turned it away: nothing of this occurrence is owed
  if (outcome === 'refused') return { instanceId: null, outcome: 'refused' };
  if (outcome === 'duplicate') {
    // This occurrence already entered and is still alive — unless its start never got
    // through: this retry is the first chance to finish it
    if (env.JOURNEY.resume !== undefined) {
      // A runtime that records its starts (AWS) retries the recorded one
      await env.JOURNEY.resume({ workflow, subject });
      return { instanceId: null, outcome: 'duplicate' };
    }
    // A runtime that does not (Cloudflare): the ledger alone says a start is owed. Only a retry
    // of this very attempt — same instance id, so same occurrence and ts — may finish it. The id
    // is the platform's identity too, so creating it again is idempotent (`createInstance`).
    const entry = await store.getEntry(workflow, subject, occurrence);
    if (entry?.instanceId !== instanceId || entry.status !== 'running' || entry.admitted) {
      return { instanceId: null, outcome: 'duplicate' };
    }
    // Reported as started only when this retry is what created it: a duplicate delivery of an
    // event whose first attempt succeeded finds the instance there and starts nothing
    const created = await createInstance(env, instanceId, params);
    if (created === 'ended') return overDeadInstance(store, workflow, instanceId);
    return created === 'created'
      ? { instanceId, outcome: 'started' }
      : { instanceId: null, outcome: 'duplicate' };
  }

  try {
    // A recorded start (AWS) is its own idempotency: there `get` finds the record even when the
    // submit failed, so only a runtime without one reads "already exists" as success
    if (execution !== undefined) await env.JOURNEY.create({ id: instanceId, params });
    else if ((await createInstance(env, instanceId, params)) === 'ended') {
      return await overDeadInstance(store, workflow, instanceId);
    }
  } catch (error) {
    // A recorded start stays: the runtime may have taken it, and a retry with the same name
    // and payload finds that execution instead of starting a second one
    if (execution !== undefined) throw error;
    if (outcome === 'reclaimed') {
      // Put the corpse back rather than deleting it: the entry is still a
      // failure, and dropping the row would erase that from the ledger.
      await store.setEntryStatus(instanceId, 'failed');
    } else {
      // Roll the ledger back so a retried ingest can enter — otherwise the
      // ledger would permanently record an entry that never ran.
      await store.removeEntry(instanceId);
    }
    throw error;
  }
  return { instanceId, outcome: 'started' };
}

const utf8 = new TextEncoder();

/**
 * Instance id: addressable (the host gets it directly to wake it), ≤100
 * chars, legal charset. The murmur3 fingerprints keep ids distinct when the
 * sanitized/truncated subject alone would collide, and tell apart two entries
 * of one user made at the same ts by different occurrences (re-entry). The
 * same occurrence always yields the same id: a retried start is idempotent on
 * the platform too.
 *
 * The workflow id is the author's (`checkout.recovery`, `onboarding/v2`), so it is sanitized
 * like the user id: Cloudflare takes only `^[a-zA-Z0-9_][a-zA-Z0-9-_]*$` and answers anything
 * else `instance.invalid_id` on every start. The hash that follows keeps two workflows whose
 * ids sanitize alike apart.
 */
function buildInstanceId(
  workflow: string,
  hash: string,
  subject: string,
  ts: number,
  occurrence: string
): string {
  // A subject is a UUID: its dashes go, so the id still splits on them
  const uid = subject.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24);
  const fingerprint = murmur3(utf8.encode(subject)).toString(36);
  const occurrenceFingerprint = murmur3(utf8.encode(occurrence)).toString(36);
  const name = workflow
    .slice(0, 32)
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/^-/, '_');
  return `${name}-${hash.slice(0, 8)}-${uid}-${fingerprint}-${ts.toString(36)}-${occurrenceFingerprint}`;
}

/* --------------------------------- identify --------------------------------- */

export interface IdentifyResult {
  ok: true;
  props: ProfileProps;
  woke: number;
  started: string[];
}

/**
 * Merge-patch profile properties (a null removes one), then wake property waits
 * and re-evaluate segment triggers. The merge is one statement in the store, so
 * two identifies landing together cannot lose each other's fields.
 */
export async function identifyUser(
  env: JourneyEnv,
  subject: string,
  props: ProfileProps,
  store: JourneyStore,
  /** When these values were read; a property written later stays. The Worker's clock by default. */
  at?: number
): Promise<IdentifyResult> {
  await refuseIfErased(store, subject);
  const ts = Date.now();
  const merged = await store.mergeProfile(subject, props, at ?? ts);
  // A property wait subscribes to its own property's channel (see relevantEvents): only the
  // waits on what this patch touched wake up
  const woke = await wakeSubscribers(
    env,
    store,
    subject,
    Object.keys(props).map(profileUpdatedEvent)
  );
  // A profile change can move the user into (or out of) a segment that reads what it patched
  const started = await refreshSegments(
    env,
    store,
    subject,
    { properties: Object.keys(props) },
    ts
  );
  return { ok: true, props: merged, woke, started };
}

export interface DeviceRegistration {
  deviceId?: string | undefined;
  userId?: string | undefined;
  visitorId?: string | undefined;
  token: string;
  platform: string;
}

/**
 * The subject the ids name, made on first use. A visitor signing in as a user becomes them: a new
 * user takes over the anonymous subject as it is, and an existing one takes in what it holds,
 * once. Its journeys carry on as the user's (`instanceOwner`), except one the user is already
 * in, which stops. Every signed-in batch names both ids, and after the first sign-in this is one
 * lookup.
 */
export async function resolveSubject(
  env: JourneyEnv,
  store: JourneyStore,
  ids: SubjectIds,
  at = Date.now()
): Promise<{ subject: string; anonymous: boolean }> {
  const { subject, anonymous, merge, promoted, erased } = await store.resolveSubject(ids, at);
  if (erased === true) throw new UserErasedError(subject);
  if (erased === undefined) await refuseIfErased(store, subject);
  if (merge !== undefined) {
    for (const instanceId of merge.dropped) await stopInstance(env, instanceId);
  }
  if (merge !== undefined || promoted === true) {
    // A user id they did not have, and what moved, can settle what their journeys wait on; and
    // segments are about users, which an anonymous subject was not
    await wakeSubscribers(env, store, subject, [
      profileUpdatedEvent(USER_ID_PROPERTY),
      ...(merge === undefined
        ? []
        : [DEVICES_UPDATED_EVENT, ...merge.events, ...merge.props.map(profileUpdatedEvent)]),
    ]);
    await refreshSegments(env, store, subject, { all: true });
  }
  return { subject, anonymous };
}

/**
 * A push token registered for its current owner: the user, or before sign-in the visitor. The
 * device holds only that, so a token moves to whoever registered it last. Wakes the waits that read
 * devices (`reachable('push')` inside `waitUntil`), for the new owner and the previous one.
 */
export async function registerDevice(
  env: JourneyEnv,
  device: DeviceRegistration,
  store: JourneyStore
): Promise<{ ok: true; woke: number }> {
  const { deviceId, userId, visitorId, token, platform } = device;
  let subject: string;
  let previous: string[];
  for (let attempt = 1; ; attempt++) {
    ({ subject } = await resolveSubject(env, store, { userId, visitorId }));
    try {
      previous = await store.upsertDevice({ deviceId, subject, token, platform, at: Date.now() });
      break;
    } catch (error) {
      // Merged into a user meanwhile: the ids name the user now
      if (!(error instanceof SubjectMergedError) || attempt >= 3) throw error;
    }
  }
  let woke = await wakeSubscribers(env, store, subject, [DEVICES_UPDATED_EVENT]);
  await refreshSegments(env, store, subject, { devices: true });
  for (const owner of previous) {
    woke += await wakeSubscribers(env, store, owner, [DEVICES_UPDATED_EVENT]);
    await refreshSegments(env, store, owner, { devices: true });
  }
  return { ok: true, woke };
}

/** Workflow instance states that will never run another step. */
const STOPPED_STATUSES = new Set(['complete', 'errored', 'terminated']);

/** Whether the instance reports a terminal state. An unreadable status says nothing: false. */
async function hasEnded(instance: WorkflowInstanceLike): Promise<boolean> {
  const status = await instance.status?.().catch(() => undefined);
  return status !== undefined && STOPPED_STATUSES.has(status.status);
}

/**
 * Stop one admitted instance for good; true once it is known not to run again: terminated, or
 * already in a terminal state (terminate refuses those). Any other failure is not taken for
 * "already gone": it answers false, and the erasure waits for a retry.
 *
 * An admitted instance the platform no longer knows counts as stopped too — but only an
 * admitted one. Admission is the runner's first act, so an admitted instance did reach the
 * runtime: not found now means it finished and was evicted. An entry that is not admitted is
 * never passed here: for it, not found may just as well mean its `create` is still in flight.
 */
async function stopInstance(env: JourneyEnv, instanceId: string): Promise<boolean> {
  let instance: WorkflowInstanceLike;
  try {
    instance = await env.JOURNEY.get(instanceId);
  } catch (error) {
    if (error instanceof InstanceNotFoundError) return true;
    console.warn(`[workflow] looking up ${instanceId} to stop it failed`, error);
    return false;
  }
  if (instance.terminate === undefined) return false;
  try {
    await instance.terminate();
    return true;
  } catch (error) {
    if (await hasEnded(instance)) return true;
    console.warn(`[workflow] terminating ${instanceId} failed`, error);
    return false;
  }
}

/**
 * Carry out a recorded erasure: stop every running instance of the user, and only once all are
 * known not to run erase their data. The tombstone is already committed, so no new entry,
 * event, profile or device of theirs lands meanwhile.
 *
 * An entry's runner admits itself before its first effect (`admitInstance`, mutually exclusive
 * with the tombstone's commit), which splits the running instances in two:
 *
 * - not admitted: nothing of it has run, and nothing will — a `create` still in flight, or a
 *   runner invoked later, meets the tombstone at admission and exits. No stop is needed, and
 *   none would be reliable: the platform may not know the instance yet.
 * - admitted: it did reach the runtime and must be stopped (`stopInstance`), or it would write
 *   rows back after the erase. One that will not stop leaves the erasure pending.
 *
 * Erasing nothing until then keeps the entries that name the instances still to stop, so a
 * retry can finish the job. The tombstone outlives the erase (`erased_at`), which is what makes
 * a repeat idempotent and a late write harmless. There is no straggler to come back for: every
 * write about a user runs in the user's locked transaction, the same lock the tombstone takes,
 * so a write either committed before the tombstone — and `forgetUser` deletes it here — or
 * waited for the lock and is refused by the tombstone it then sees.
 */
async function eraseUser(
  env: JourneyEnv,
  subject: string,
  store: JourneyStore,
  now: number
): Promise<{ erased: boolean; pending: string[] }> {
  const pending: string[] = [];
  for (const { instanceId, admitted } of await store.runningInstances(subject)) {
    if (!admitted) continue;
    if (!(await stopInstance(env, instanceId))) pending.push(instanceId);
  }
  if (pending.length > 0) return { erased: false, pending };
  await store.forgetUser(subject, now);
  return { erased: true, pending };
}

/**
 * Forget a user (a deleted account): the tombstone is committed first, then the erasure carried
 * out. `erased: true` means every admitted runner of theirs was confirmed stopped, the entries
 * never admitted can never run, and the data is deleted — for good, with no time window and no
 * second pass: the tombstone commits under the user's lock, which every write about the user
 * also takes, so nothing of theirs can land after it. An admitted instance that will not stop
 * leaves it pending — nothing erased yet — and the scheduled sweep retries it; `erased: false`
 * says so. A user already erased answers `erased: true` again, with nothing to do.
 */
export async function forgetUser(
  env: JourneyEnv,
  subject: string,
  store: JourneyStore,
  now = Date.now()
): Promise<{ ok: true; erased: boolean; pending: string[] }> {
  await store.requestErasure(subject, now);
  return { ok: true, ...(await eraseUser(env, subject, store, now)) };
}

/**
 * The user signed out on the device: the token stays registered, bound to nobody, so the next
 * sign-in only has to bind it again. Wakes the former owner's device waits (`reachable('push')`
 * may no longer hold).
 */
export async function unbindDevice(
  env: JourneyEnv,
  token: string,
  store: JourneyStore
): Promise<{ ok: true; woke: number }> {
  const owner = await store.unbindDevice(token, Date.now());
  if (owner === undefined) return { ok: true, woke: 0 };
  const woke = await wakeSubscribers(env, store, owner, [DEVICES_UPDATED_EVENT]);
  await refreshSegments(env, store, owner, { devices: true });
  return { ok: true, woke };
}

/** A push token forgotten for good (the push service reports it gone); wakes its owner's device waits. */
export async function removeDevice(
  env: JourneyEnv,
  token: string,
  store: JourneyStore
): Promise<{ ok: true; woke: number }> {
  const owner = await store.removeDevice(token);
  if (owner === undefined) return { ok: true, woke: 0 };
  const woke = await wakeSubscribers(env, store, owner, [DEVICES_UPDATED_EVENT]);
  await refreshSegments(env, store, owner, { devices: true });
  return { ok: true, woke };
}

/* ---------------------------------- deploy ---------------------------------- */

export interface DeployResult {
  workflows: string[];
  /**
   * Workflows whose trigger type has no runtime routing yet — they deploy (the
   * IR is stored and versioned) but will never start until the routing lands.
   * Currently: webhook (TODO — needs endpoint allocation).
   */
  unrouted: { workflow: string; trigger: TriggerIR['type'] }[];
  /**
   * Whether the routes now point at this bundle: always for a forced deploy, false for a
   * versioned one when a version as new or newer is already live (nothing was swapped).
   */
  applied: boolean;
  /**
   * What this deploy took from the journeys still running (`checkInFlight`): empty unless the
   * deploy was told to break them (`breakInFlight`), since otherwise it refuses.
   */
  inFlight: InFlightProblem[];
}

/** A deploy refused because the bundle would break journeys still running: see `problems`. */
export class InFlightError extends Error {
  override readonly name = 'InFlightError';
  constructor(readonly problems: readonly InFlightProblem[]) {
    const journeys = new Set(problems.map((p) => `${p.workflow}@${p.contentHash}`)).size;
    super(
      `the bundle would break in-flight journeys on ${journeys} pinned ${journeys === 1 ? 'version' : 'versions'}: ${describeInFlight(problems).join(' | ')}`
    );
  }
}

export interface DeployOptions {
  /**
   * The code version the bundle was compiled into. The swap then happens only over an older live
   * version (how journeyWorker applies its own bundle), unless `force` is set.
   */
  version?: BundleVersion | undefined;
  /** Swap the routes whatever version is live, and record `version` as live (`POST /bundle/deploy`). */
  force?: boolean | undefined;
  /**
   * The config whose templates the code serves: with it, pinned message nodes are checked against
   * the registry (a new required prop, a template gone); without it, only against the bundle.
   */
  config?: JourneyConfig | undefined;
  /** Deploy although it breaks in-flight journeys; what it breaks is returned in `inFlight`. */
  breakInFlight?: boolean | undefined;
}

/** A bundle whose declared hashes do not describe its contents — rejected before anything is written. */
export class BundleIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BundleIntegrityError';
  }
}

/**
 * Recompute every declared contentHash and refuse the bundle if one disagrees.
 *
 * The contentHash is the address an in-flight journey reads its IR from, so
 * a hash that does not describe its own content is a way to change what a
 * pinned instance executes: submit an edited flow under the old hash and the
 * next replay picks it up. The compiler always computes the hash it ships, so
 * a mismatch means a hand-rolled payload or a stale client — neither should be
 * able to overwrite a version that journeys are running.
 *
 * Each hash is recomputed exactly the way its compiler produced it: a workflow
 * hashes its whole IR (contentHash strips itself), a segment hashes only its
 * condition. Mirroring them is load-bearing — recomputing a segment over the
 * whole record would reject every honest deploy.
 */
function verifyBundleHashes(parsed: BundleIR): void {
  const mismatched: string[] = [];
  for (const workflow of parsed.workflows) {
    if (semanticHash(workflow) !== workflow.contentHash) {
      mismatched.push(`workflow '${workflow.id}'`);
    }
  }
  for (const segment of parsed.segments) {
    if (semanticHash(segment.condition) !== segment.contentHash) {
      mismatched.push(`segment '${segment.id}'`);
    }
  }
  if (mismatched.length > 0) {
    throw new BundleIntegrityError(
      `contentHash does not match content for ${mismatched.join(', ')} — recompile the bundle instead of editing it by hand`
    );
  }
}

/**
 * Bundle deploy, terraform-apply style: workflow bodies first (content-addressed, so a failed
 * deploy leaves only harmless orphans), then the routing swap. With a `version` the swap happens
 * only over an older live version (`replaceRoutesIfNewer`) — how journeyWorker applies the bundle
 * compiled into it — unless `force` is set: then it happens whatever is live, and the version is
 * recorded as live (`POST /bundle/deploy`). Without a version it is forced and records nothing
 * (`POST /deploy`, a hand-posted bundle).
 *
 * Before any write, the bundle is held against the journeys still running (`checkInFlight`): one
 * that removes a segment or action a pinned IR names, or — with the `config` — a template a pinned
 * message can no longer be sent with, is refused with `InFlightError`, unless `breakInFlight` says
 * to deploy anyway (the refusal is a deploy-time guard; see README "Versioning" for why nothing is
 * pinned beyond the IR). On Cloudflare a published version's code serves at once, and whether a
 * running instance resumes on the version it started on is not documented, so the place to run
 * the same check is before publishing: `sendwend plan`.
 */
export async function deployBundle(
  env: JourneyEnv,
  bundle: unknown,
  store: JourneyStore,
  { version, force = false, config, breakInFlight = false }: DeployOptions = {}
): Promise<DeployResult> {
  const parsed = BundleIR.parse(bundle);
  // Before any write: a bad hash must not reach the store, where it would address content it does not describe
  verifyBundleHashes(parsed);
  // Nor a bundle the database cannot hold: the host migrates, the engine only checks
  const problems = await store.checkSchema();
  if (problems.length > 0) throw new SchemaMismatchError(problems);
  // Nor one that takes from running journeys what their pinned IR still names
  const inFlight = checkInFlight(await pinnedWorkflows(store), parsed, config);
  if (inFlight.length > 0 && !breakInFlight) throw new InFlightError(inFlight);

  for (const workflow of parsed.workflows) await store.putWorkflowIR(workflow);
  let applied = true;
  if (version === undefined || force) await store.replaceRoutes(parsed, version);
  else applied = await store.replaceRoutesIfNewer(parsed, version);

  const unrouted = parsed.workflows
    .filter((workflow) => workflow.trigger.type === 'webhook')
    .map((workflow) => ({ workflow: workflow.id, trigger: workflow.trigger.type }));

  return {
    workflows: parsed.workflows.map((w) => `${w.id}@${w.contentHash.slice(0, 8)}`),
    unrouted,
    applied,
    inFlight,
  };
}

/* ------------------------------- subscriptions ------------------------------- */

/** The channels a user opts out of per topic: `suppression` rows are keyed by (user, channel, topic). */
export const SUBSCRIPTION_CHANNELS = ['email', 'push'] as const;
export type SubscriptionChannel = (typeof SUBSCRIPTION_CHANNELS)[number];

/**
 * Where a user stands with one channel: `true` is subscribed, per topic and for the channel as
 * a whole. The two are independent records: `all: false` masks every topic, whatever `topics`
 * says about it, and `all: true` does not switch a topic back on.
 */
export interface ChannelSubscriptions<T extends string = string> {
  /**
   * False once the user opted out of the whole channel (all email, all push). No topic is sent
   * while it is false, however `topics` reads, so a consumer treats it as masking every topic.
   */
  all: boolean;
  /**
   * Each declared topic: false once the user opted out of it on this channel. A topic's flag is
   * its own record, answered as it is even while `all` is false, and it stays false when `all`
   * turns true again until a patch names the topic.
   */
  topics: Record<T, boolean>;
}

/**
 * A user's subscriptions, topic × channel — what `GET /subscriptions/:subject` answers. Every
 * channel lists every declared topic: a topic is a content category, and the user chooses per
 * channel whether to get it.
 */
export interface Subscriptions<T extends string = string> {
  email: ChannelSubscriptions<T>;
  push: ChannelSubscriptions<T>;
}

/** One channel's part of a patch: only what changes. */
export interface ChannelSubscriptionsPatch<T extends string = string> {
  all?: boolean;
  topics?: Partial<Record<T, boolean>>;
}

/**
 * What `PUT /subscriptions/:subject` takes: only what changes; an omitted channel or field stays
 * as it is. `all: true` clears the channel-wide opt-out only — a topic opted out on its own stays
 * off until the patch names it (a "subscribe to all" sends `all: true` plus every topic `true`).
 */
export interface SubscriptionsPatch<T extends string = string> {
  email?: ChannelSubscriptionsPatch<T>;
  push?: ChannelSubscriptionsPatch<T>;
}

/** One field of a patch refused, with the path the producer can fix. */
export interface SubscriptionsIssue {
  path: string;
  message: string;
}

/**
 * A subscriptions patch as it arrives over HTTP: untrusted JSON, read field by field and never
 * cast. Every topic must be one the bundle declares — the engine's list, not the caller's word.
 */
export function parseSubscriptionsPatch(
  body: unknown,
  topics: readonly string[]
): { ok: true; patch: SubscriptionsPatch } | { ok: false; issues: SubscriptionsIssue[] } {
  const issues: SubscriptionsIssue[] = [];
  const object = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!object(body)) return { ok: false, issues: [{ path: '', message: 'must be an object' }] };
  const known = new Set(topics);
  const patch: SubscriptionsPatch = {};
  for (const [channel, value] of Object.entries(body)) {
    if (!(SUBSCRIPTION_CHANNELS as readonly string[]).includes(channel)) {
      issues.push({ path: channel, message: 'not a subscription channel' });
      continue;
    }
    if (!object(value)) {
      issues.push({ path: channel, message: 'must be an object' });
      continue;
    }
    const part: ChannelSubscriptionsPatch = {};
    for (const [field, setting] of Object.entries(value)) {
      if (field === 'all') {
        if (typeof setting === 'boolean') part.all = setting;
        else issues.push({ path: `${channel}.all`, message: 'must be a boolean' });
      } else if (field === 'topics') {
        if (!object(setting)) {
          issues.push({ path: `${channel}.topics`, message: 'must be an object' });
          continue;
        }
        const chosen: Record<string, boolean> = {};
        for (const [topic, subscribed] of Object.entries(setting)) {
          if (!known.has(topic)) {
            issues.push({ path: `${channel}.topics.${topic}`, message: 'not a declared topic' });
          } else if (typeof subscribed !== 'boolean') {
            issues.push({ path: `${channel}.topics.${topic}`, message: 'must be a boolean' });
          } else {
            chosen[topic] = subscribed;
          }
        }
        part.topics = chosen;
      } else {
        issues.push({ path: `${channel}.${field}`, message: 'unknown field' });
      }
    }
    patch[channel as SubscriptionChannel] = part;
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, patch };
}

async function readSubscriptions(
  store: JourneyStore,
  subject: string,
  topics: readonly string[]
): Promise<Subscriptions> {
  const read = async (channel: SubscriptionChannel): Promise<ChannelSubscriptions> => {
    const suppressed = new Set(await store.listSuppressions(subject, channel));
    return {
      all: !suppressed.has(null),
      topics: Object.fromEntries(topics.map((topic) => [topic, !suppressed.has(topic)])),
    };
  };
  return { email: await read('email'), push: await read('push') };
}

/**
 * The user's subscriptions over the declared `topics`; a user with an erasure tombstone is
 * refused. No subject (nobody by that id yet): subscribed to everything, and nobody is made.
 */
export async function getSubscriptions(
  store: JourneyStore,
  subject: string | undefined,
  topics: readonly string[]
): Promise<Subscriptions> {
  if (subject === undefined) {
    const all = { all: true, topics: Object.fromEntries(topics.map((topic) => [topic, true])) };
    return { email: all, push: structuredClone(all) };
  }
  await refuseIfErased(store, subject);
  return readSubscriptions(store, subject, topics);
}

/**
 * Apply a patch — each field given sets or clears the matching opt-out, one transaction per
 * channel — and answer the subscriptions as they now stand. A change of a channel's `all` is a
 * change of its reachability, so the waits reading it wake, both ways: an
 * `exitWhen: not(reachable('email'))` fires on the opt-out, and a wait for the channel to become
 * reachable resumes on the opt-in. Email waits key on the address property, push waits on the
 * device channel (`reachable('push')` subscribes to device changes).
 */
export async function setSubscriptions(
  env: JourneyEnv,
  store: JourneyStore,
  subject: string,
  patch: SubscriptionsPatch,
  topics: readonly string[],
  now = Date.now()
): Promise<Subscriptions> {
  await refuseIfErased(store, subject);
  for (const channel of SUBSCRIPTION_CHANNELS) {
    const part = patch[channel];
    if (part === undefined) continue;
    const changes: SuppressionChange[] = [];
    if (part.all !== undefined) changes.push({ topic: null, suppressed: !part.all });
    for (const [topic, subscribed] of Object.entries(part.topics ?? {})) {
      if (subscribed !== undefined) changes.push({ topic, suppressed: !subscribed });
    }
    if (changes.length === 0) continue;
    await store.updateSuppressions(subject, channel, changes, now);
    if (part.all !== undefined) {
      const wake =
        channel === 'push'
          ? DEVICES_UPDATED_EVENT
          : profileUpdatedEvent(RECIPIENT_PROPERTY.email ?? 'email');
      await wakeSubscribers(env, store, subject, [wake]);
      await refreshSegments(env, store, subject, { channels: [channel] }, now);
    }
  }
  return readSubscriptions(store, subject, topics);
}

/** The copy a message-scoped request came from: the channel it went out on, and its topic. */
export interface MessageOrigin<T extends string = string> {
  channel: SubscriptionChannel;
  topic: T;
}

/**
 * A user's subscriptions reached through one of their copies — what
 * `GET` / `PUT /subscriptions/by-message/:messageId` answer: the record, plus which channel and
 * topic that copy belonged to, so a preference page opened from an email can highlight it.
 */
export interface MessageSubscriptions<T extends string = string> extends Subscriptions<T> {
  message: MessageOrigin<T>;
}

/**
 * The recipient of a topic copy, by the copy's id. The id is the capability: a UUID nobody can
 * guess, the same trust `/t/u/<message>` runs on. Undefined — a 404 — for an id that names no
 * copy (never sent, or erased with its user by `forgetUser`), and for a transactional one, which
 * has nothing to opt out of; the same rule as `/t/u`. A push copy's `push_<platform>` channel
 * reads as `push`, the channel its subscriptions are keyed on.
 */
export async function resolveMessageOwner(
  store: JourneyStore,
  messageId: string
): Promise<{ subject: string; message: MessageOrigin } | undefined> {
  if (!isMessageId(messageId)) return undefined;
  const found = await store.reporting.lookupMessage(messageId);
  if (found === undefined) return undefined;
  const { subject, topic } = found;
  // A transactional copy has no topic, and a Slack or Discord copy no subscriptions at all
  if (topic === null) return undefined;
  const channel =
    found.channel === 'email' ? 'email' : found.channel.startsWith('push') ? 'push' : undefined;
  if (channel === undefined) return undefined;
  return { subject, message: { channel, topic } };
}

/** `getSubscriptions` for the copy's recipient, with the copy's channel and topic; undefined when `resolveMessageOwner` is. */
export async function getSubscriptionsByMessage(
  store: JourneyStore,
  messageId: string,
  topics: readonly string[]
): Promise<MessageSubscriptions | undefined> {
  const owner = await resolveMessageOwner(store, messageId);
  if (owner === undefined) return undefined;
  return { ...(await getSubscriptions(store, owner.subject, topics)), message: owner.message };
}

/** `setSubscriptions` for the copy's recipient, answering as `getSubscriptionsByMessage` does; undefined when `resolveMessageOwner` is. */
export async function setSubscriptionsByMessage(
  env: JourneyEnv,
  store: JourneyStore,
  messageId: string,
  patch: SubscriptionsPatch,
  topics: readonly string[],
  now = Date.now()
): Promise<MessageSubscriptions | undefined> {
  const owner = await resolveMessageOwner(store, messageId);
  if (owner === undefined) return undefined;
  return {
    ...(await setSubscriptions(env, store, owner.subject, patch, topics, now)),
    message: owner.message,
  };
}

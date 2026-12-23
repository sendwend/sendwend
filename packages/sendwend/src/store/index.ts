import type { LinkPurpose, MessageContent, PushDevice } from '../engine/ports';
import type { BundleIR, ConditionIR, ReentryIR, ScalarIR, WorkflowIR } from '../ir';

/**
 * The journey engine's data plane. Postgres is the store (`PostgresJourneyStore`); this
 * interface is the port the host, the runner and the fact source use to persist or look
 * anything up, and what a test stub implements in its place. Execution (durable steps,
 * sleeps, wake-ups) is the workflow runtime's job and stays out of here.
 *
 * Timestamps are epoch milliseconds throughout; a store may persist them in
 * its native type as long as `sinceMs` comparisons behave.
 */

/**
 * A profile patch or a stored profile. On the way in, `null` means "remove
 * this property" (RFC 7386 merge-patch, the only way the API has to unset
 * one); a stored profile never contains null.
 */
export type ProfileProps = Record<string, ScalarIR | null | undefined>;

export interface EventInput {
  /** The occurrence's identity, chosen by the sender; a second insert with the same id is a no-op. */
  id: string;
  subject: string;
  event: string;
  ts: number;
  payload: Record<string, unknown>;
}

export interface TriggerRoute {
  workflow: string;
  hash: string;
  /** Payload gate (payload-only condition tree), or null when the trigger has none. */
  where: ConditionIR | null;
  /** Profile gate, or null. */
  filter: ConditionIR | null;
  /** Whether a visitor not signed in may enter. */
  visitors: boolean;
  /** The workflow's re-entry policy, deployed with the route. */
  reentry: ReentryIR;
  /**
   * The code version that applied these routes; absent after a hand-posted `POST /deploy`. Read
   * in the same row as the hash, so the pair is always one deploy's.
   */
  version?: string | undefined;
}

export interface SegmentTriggerRoute {
  workflow: string;
  hash: string;
  segment: string;
  /**
   * The segment is being seeded: a user found matching is recorded as a member and no journey
   * is started for them.
   */
  seeding?: boolean | undefined;
  /** As `TriggerRoute.reentry`. */
  reentry: ReentryIR;
  /** As `TriggerRoute.version`. */
  version?: string | undefined;
}

/**
 * A Worker version, as Cloudflare's version metadata binding names it: the bundle compiled into
 * that version goes live only over an older one (`replaceRoutesIfNewer`).
 */
export interface BundleVersion {
  id: string;
  /** When the version was created (epoch ms): later versions are newer. */
  createdAt: number;
}

/** A workflow version journeys are still running on: the hash their entries pin, and how many. */
export interface RunningPin {
  workflow: string;
  contentHash: string;
  running: number;
}

export interface EntryInput {
  workflow: string;
  subject: string;
  instanceId: string;
  hash: string;
  /** The entry's anchor: the triggering event's time, or when the segment membership began. */
  ts: number;
  /**
   * The triggering occurrence's stable identity: the event id from ingest, or the segment
   * membership (segment and since when) for a segment trigger. A retry of the same occurrence
   * carries the same one, and the ledger holds at most one entry per (workflow, user,
   * occurrence) — the idempotency every re-entry mode keeps.
   */
  occurrence: string;
  /** The workflow's re-entry policy, from the IR the entry pins. */
  reentry: ReentryIR;
  /**
   * The instance's start, recorded in the same transaction as the entry — for a runtime whose
   * start is an asynchronous submit (AWS) that may have to be retried.
   */
  execution?: ExecutionStart | undefined;
}

/** How an instance is started on a runtime that submits it: replayed as is on every retry. */
export interface ExecutionStart {
  /** The runtime's idempotency key (the durable execution name). */
  name: string;
  /** What is invoked: a qualified function ARN, its version included. */
  target: string;
  /** The exact payload: a retried submit must send the same bytes, or the runtime refuses it. */
  input: string;
}

export interface ExecutionRecord extends ExecutionStart {
  instanceId: string;
  workflow: string;
  subject: string;
  createdAt: number;
  submittedAt?: number | undefined;
  arn?: string | undefined;
  unresolvedAt?: number | undefined;
  callbackId?: string | undefined;
  /** Bumped by every wait the instance arms: a wake or a cleanup of an older one leaves it alone. */
  generation: number;
  deadlineAt?: number | undefined;
  checkedAt?: number | undefined;
  stoppedAt?: number | undefined;
}

/**
 * What a runtime that submits its starts and parks waits on one-shot callbacks (AWS) keeps
 * beside the entry ledger. The runtime holds the execution history; this holds only the
 * mapping from the engine's instance id to it.
 */
export interface ExecutionRegistry {
  get(instanceId: string): Promise<ExecutionRecord | undefined>;
  /**
   * Starts not yet confirmed and not given up on, oldest first: of one (workflow, user) entry
   * still running, or every one created before `createdBefore`.
   */
  pendingStarts(filter: {
    workflow?: string;
    subject?: string;
    createdBefore?: number;
    limit: number;
  }): Promise<ExecutionRecord[]>;
  markSubmitted(instanceId: string, arn: string | undefined, at: number): Promise<void>;
  markUnresolved(instanceId: string, at: number): Promise<void>;
  setArn(instanceId: string, arn: string): Promise<void>;
  /** Record the callback a wait parks on; false when a newer generation is already armed. */
  armCallback(
    instanceId: string,
    callback: { id: string; generation: number; deadlineAt?: number | undefined }
  ): Promise<boolean>;
  /** Forget the callback — only if it is still that generation's. */
  clearCallback(instanceId: string, generation: number): Promise<void>;
  /** Submitted executions whose entry is still running, least recently checked first. */
  toReconcile(limit: number, checkedBefore: number): Promise<ExecutionRecord[]>;
  markChecked(instanceId: string, at: number): Promise<void>;
  /** Record the first stop; a later one keeps it. */
  markStopped(instanceId: string, at: number): Promise<void>;
}

/**
 * How an entry attempt ended:
 * - `entered`: a new row for the occurrence;
 * - `reclaimed`: the occurrence's own 'failed' row (a dead instance) taken over;
 * - `duplicate`: the occurrence already holds a live entry (running or ended);
 * - `refused`: the re-entry policy turned it away; nothing of it is owed.
 */
export type EntryOutcome = 'entered' | 'reclaimed' | 'duplicate' | 'refused';

/** A device registered for pushes: its provider token belongs to the user who registered it last. */
export interface DeviceInput {
  deviceId?: string | undefined;
  /** The subject the device belongs to now. */
  subject: string;
  token: string;
  /** `ios` (APNs) or `android` (FCM): which provider the token belongs to. */
  platform: string;
  at: number;
}

/** What signing an anonymous subject in as an existing user moved, from it to the user. */
export interface SubjectMerge {
  /** The anonymous subject, marked `merged` now: its rows are the user's. */
  from: string;
  /** Instances dropped because the user is already in the same workflow: to stop. */
  dropped: string[];
  /** The event names and profile properties the user gained: their waits must wake. */
  events: string[];
  props: string[];
}

/** The app's ids for someone: a signed-in `userId`, the install's `visitorId`, or both. */
export interface SubjectIds {
  userId?: string | undefined;
  visitorId?: string | undefined;
}

/** Who the ids name. */
export interface ResolvedSubject {
  subject: string;
  /** No user id maps to them yet. */
  anonymous: boolean;
  /** With both ids, the anonymous subject turned out to be an existing user: what moved. */
  merge?: SubjectMerge | undefined;
  /** With both ids, the anonymous subject became a new user in place: its user id is new. */
  promoted?: boolean | undefined;
  /** Whether the subject has an erasure tombstone, when the lookup read it; undefined: not read. */
  erased?: boolean | undefined;
}

/** An instance of a user still in the ledger, and whether its runner was admitted (see `admitInstance`). */
export interface RunningInstance {
  instanceId: string;
  /** False until the runner admitted itself: nothing has run, and the tombstone keeps it that way. */
  admitted: boolean;
}

/** One entry: the attempt it records and how far that attempt got. */
export interface EntryState {
  instanceId: string;
  /** 'running' until the run finalizes it ('completed', 'goal', 'failed', …). */
  status: string;
  /** The runner admitted itself (`admitInstance`): the instance did reach the runtime. */
  admitted: boolean;
}

/** An entry still waiting for its first admission (`unadmittedEntries`). */
export interface UnadmittedEntry {
  instanceId: string;
  workflow: string;
  subject: string;
}

/** A running entry whose runner admitted itself (`admittedEntries`). */
export interface AdmittedEntry {
  instanceId: string;
  workflow: string;
  subject: string;
}

/** A store plus how to release what opening it acquired (a connection, say). */
export interface StoreLease {
  store: JourneyStore;
  close?: () => Promise<void>;
}

import type { HoldsQuestion } from '../condition/holds';
import type { ErasureState } from './erasure';
import type { OwedStart, SegmentChanges, TransitionResult } from './segments';

export { type ErasureState, SubjectMergedError, UserErasedError } from './erasure';
export { instanceOwner } from './identity';

/**
 * The live database lacks tables or columns the engine reads (an SDK upgrade added them, or the
 * host never ran the migration). Raised before a deploy writes anything.
 */
export class SchemaMismatchError extends Error {
  override readonly name = 'SchemaMismatchError';

  constructor(readonly problems: readonly string[]) {
    super(
      `the database does not match sendwend's tables — regenerate the drizzle schema (sendwend generate) and run your migrations:\n  ${problems.join('\n  ')}`
    );
  }
}

/** A message copy as reporting records it, before it goes out. */
export interface MessageRecord {
  idempotencyKey: string;
  workflow: string;
  instanceId: string;
  nodeId: string;
  template: string;
  /** Where the copy lands: `email`, `push_ios`, `push_android`. */
  channel: string;
  subject: string;
  /** An email's subscription topic; null for a transactional email and for every other channel. */
  topic: string | null;
  sentAt: number;
}

/** What an email provider reported about a copy it sent (see `JourneyReporting.recordEmailFeedback`). */
export interface EmailFeedback {
  /** The provider's id for the email: SES's MessageId, Resend's email id. */
  providerMessageId: string;
  /** `bounce`: a permanent (hard) bounce; `complaint`: the recipient marked it as spam. */
  kind: 'bounce' | 'complaint';
  /** When the provider saw it, epoch milliseconds. */
  at: number;
}

/** Where one copy stands, as a repeated transactional request reads it (`messagesByKey`). */
export interface MessageOutcome {
  id: string;
  idempotencyKey: string;
  template: string;
  /** Where the copy lands: `email`, `push_ios`, `push_android`, `push_web`. */
  channel: string;
  /** When the copy was handed to the transport; undefined before, or after a released claim. */
  claimedAt: number | undefined;
  deliveredAt: number | undefined;
  undeliveredReason: string | undefined;
}

/** What is known of a copy without its engagement: whose it is, where it went, its topic. */
export interface MessageSummary {
  subject: string;
  channel: string;
  topic: string | null;
}

/** One opt-out to set or clear: a topic of the channel, or the whole channel (`topic: null`). */
export interface SuppressionChange {
  topic: string | null;
  suppressed: boolean;
}

/** Opt-out changes, or how to compute them from the channel's current rows (topic, null = all). */
export type SuppressionChanges =
  | readonly SuppressionChange[]
  | ((current: readonly (string | null)[]) => readonly SuppressionChange[]);

/** What a click is judged by. */
/** One tracked link of an email: where it goes and what following it means. */
export interface TrackedLink {
  url: string;
  purpose: LinkPurpose;
}

export interface ClickContext {
  url: string;
  deliveredAt: number;
  linkCount: number;
  /** The copy's clicks in the window before this one. */
  recent: { position: number; at: number }[];
}

/** An open or a click, with the verdict on who made it and where it came from. */
export interface Engagement {
  at: number;
  machine: boolean;
  /** The rule that called it a machine; null for a person. */
  reason: string | null;
  userAgent: string | null;
  /** The network the request came from (Cloudflare's `cf.asn`, `cf.asOrganization`, `cf.country`), never the address. */
  asn: number | null;
  organization: string | null;
  country: string | null;
}

/**
 * Journey reporting: where each instance stands, every copy and how it was engaged with, segment
 * sizes. The store exposes it as `reporting`; the host records it and serves email tracking.
 * Every write is idempotent — a retried step reports again.
 */
/** Bounds on when an event happened, both inclusive (epoch ms); an absent side is open. */
export interface EventWindow {
  sinceMs?: number;
  untilMs?: number;
}

export interface JourneyReporting {
  /** The instance entered: its row exists from here, so one a guard ends at once still counts. */
  instanceStarted(input: {
    workflow: string;
    instanceId: string;
    subject: string;
    at: number;
  }): Promise<void>;
  nodeReached(input: {
    workflow: string;
    instanceId: string;
    subject: string;
    nodeId: string;
    at: number;
  }): Promise<void>;
  instanceFinished(input: {
    workflow: string;
    instanceId: string;
    subject: string;
    status: string;
    at: number;
    convertedAt?: number;
  }): Promise<void>;
  /** The copy's row id; the row a retry already wrote, when there is one. */
  recordMessage(message: MessageRecord): Promise<string>;
  /**
   * Whether the copy was settled (`settleMessage`: delivered, or settled undelivered) — read from
   * the database itself, so a replayed send step never trusts a cache that missed the settle.
   */
  messageSettled(idempotencyKey: string): Promise<boolean>;
  /**
   * Mark the copy as handed to the transport, committed before the send: true when this call
   * made the claim, false when an earlier run of the step already held it — the copy may have
   * gone out then, and the engine does not send it again (see `OutboundMessage.redelivery`).
   */
  claimMessage(idempotencyKey: string, at: number): Promise<boolean>;
  /** The transport threw before taking the copy: clear the claim, so the step's retry sends it. */
  releaseMessage(idempotencyKey: string): Promise<void>;
  settleMessage(
    idempotencyKey: string,
    result:
      | { delivered: true; providerMessageId?: string | undefined }
      | { delivered: false; reason: string },
    at: number
  ): Promise<void>;
  /**
   * The copies sent under one idempotency key: the copy with exactly this key, and those whose
   * key extends it after a `#` (a transactional push, one copy per device). Read from the
   * database itself, like `messageSettled`, so a repeated request never trusts a stale cache.
   * Optional: a store without it serves no transactional messages.
   */
  messagesByKey?(idempotencyKey: string): Promise<MessageOutcome[]>;
  /**
   * An email's tracked links, in document order. A bare URL is a link of the email's content;
   * one with a purpose other than 'link' (the unsubscribe link) is followed and recorded all the
   * same, but a click on it is not engagement: it sets no `clicked_at` on the copy.
   */
  recordLinks(messageId: string, links: readonly (string | TrackedLink)[]): Promise<void>;
  /**
   * Keep what the copy said (`message_content`), as its sender reported it just before the
   * transport took it: a retried send writes it again, so the row holds the last attempt's. A
   * copy that is gone, or whose owner is being erased, records nothing. Optional: a reporting of
   * the host's own that keeps no content leaves it out.
   */
  recordContent?(messageId: string, content: MessageContent): Promise<void>;
  /**
   * Record an open of the copy, judged by `judge` against the copy (its recipient and when it was
   * delivered — when it was sent, before the transport answered); `undefined` from the judge
   * records nothing. Read and written in one transaction. False for an unknown copy. The copy's
   * `channel` lets a route refuse a copy of another channel (a push beacon given an email's id).
   */
  recordOpen(
    messageId: string,
    judge: (message: {
      subject: string;
      deliveredAt: number;
      channel: string;
    }) => Engagement | undefined
  ): Promise<boolean>;
  /**
   * Record a click on the copy's link at `position`, judged by `judge` against the link, how
   * many links the copy has and its clicks of the last `windowMs`. The copy is locked for the
   * transaction, so clicks arriving together (a scanner following every link at once) are
   * judged one after another, each seeing the ones before. When the judge asks to `backdate`,
   * the window's earlier clicks are reclassified with this one's verdict. A click implies an
   * open. Undefined for an unknown link.
   */
  recordClick(
    messageId: string,
    position: number,
    at: number,
    windowMs: number,
    judge: (link: ClickContext) => { engagement: Engagement; backdate: boolean }
  ): Promise<{ url: string; engagement: Engagement } | undefined>;
  /**
   * The email copy's recipient opted out: of the copy's topic, or with `scope: 'all'` of every
   * email. Recorded on the copy and as a suppression (the topic's row, or the channel-wide
   * null-topic row), in one transaction, which also yields who the recipient is and the topic —
   * so the caller acts on the unsubscribe without a second read. A transactional copy
   * (`topic: null`) has nothing to opt out of: nothing is recorded, and the answer says so.
   * Undefined for an unknown copy.
   */
  recordUnsubscribe(
    messageId: string,
    at: number,
    scope?: 'topic' | 'all'
  ): Promise<{ subject: string; topic: string | null } | undefined>;
  /**
   * The email provider reported the copy it knows by `providerMessageId` (the id its send
   * answered with) as bounced for good, or as marked spam by the recipient. Either one stops every
   * email with a topic to the copy's owner, the way an unsubscribe from all email does: the
   * channel-wide suppression row (topic null) is written. Transactional email still goes out.
   * A complaint also records the copy as unsubscribed; a bounce records it as undelivered
   * (`undelivered_reason` 'bounced'). In one transaction, under the owner's lock. Repeating a
   * report changes nothing. Undefined for a copy not on record, or whose owner is being erased.
   * Optional: a store without it takes no provider feedback.
   */
  recordEmailFeedback?(feedback: EmailFeedback): Promise<{ subject: string } | undefined>;
  /** The copy's owner, channel and topic; undefined for an unknown copy. */
  lookupMessage(messageId: string): Promise<MessageSummary | undefined>;
  /** A push copy the device reported it received. False for an unknown copy, or one of another channel. */
  recordDeviceDelivered(messageId: string, at: number): Promise<boolean>;
  /** Drop members of segments no longer deployed, then record every deployed segment's size. */
  snapshotSegments(at: number): Promise<{ segment: string; size: number }[]>;
}

/**
 * One launch of a broadcast (`broadcast()`): its time and how far its fan-out got. A launch
 * is a date trigger's run, kept in the same table; its time names it.
 */
/** What a broadcast's audience is counted with: its workflow, and the segments its filter reads. */
export interface BroadcastRevision {
  /** The workflow's content hash. */
  hash: string;
  /** Segment id → content hash, for every segment the filter reads, directly or not. */
  segments: Record<string, string>;
}

export interface BroadcastRun {
  /** When it starts (or started), epoch milliseconds. */
  at: number;
  /** Journeys started so far. */
  entered: number;
  /** When its fan-out ended: every page done, cancelled, or missed. */
  finishedAt: number | undefined;
  /** Why it ended without finishing: 'canceled', or 'missed' (no sweep ran it within a day). */
  skipped: string | undefined;
}

/**
 * A date trigger whose time has come and whose fan-out is not over: the route (what to start, on
 * which version) and how far it got.
 */
export interface DueDateTrigger {
  workflow: string;
  hash: string;
  reentry: ReentryIR;
  version?: string | undefined;
  /** The trigger's time, epoch milliseconds: with the workflow, the run's identity. */
  at: number;
  filter?: ConditionIR | undefined;
  /** The last user the fan-out went past; undefined before its first page. */
  after?: string | undefined;
  /** Journeys started so far. */
  entered: number;
}

/** A user a date trigger's fan-out starts: known, not a visitor, and the filter holds. */
export interface DateCandidate {
  subject: string;
  /** Their `time_zone` profile property, as it is (a time window's `tz: 'user'` reads the same). */
  timeZone?: string | undefined;
}

/**
 * Segment membership (store/segments.ts): every change goes through one statement that evaluates
 * the conditions and writes the memberships, the starts they owe and the times to look again,
 * under the users' locks.
 */
export interface SegmentStore {
  /** After a write about the user: the segments it can move, and every one if they are new. */
  refresh(subject: string, changes: SegmentChanges, now: number): Promise<TransitionResult>;
  /** The (segment, user) pairs whose time to be looked at again has come, a batch. */
  sweepDue(now: number, limit?: number): Promise<TransitionResult & { users: number }>;
  /** One batch of a segment's seeding; undefined when none is being seeded. */
  seed(
    now: number,
    limit?: number
  ): Promise<{ segment: string; users: number; done: boolean } | undefined>;
  /** Owed starts due for an attempt. */
  dueStarts(now: number, limit: number): Promise<OwedStart[]>;
  /** The start happened (or the re-entry policy refused it): nothing is owed any more. */
  completeStart(start: Pick<OwedStart, 'occurrence' | 'workflow'>): Promise<void>;
  /** The start failed: try again later. */
  deferStart(start: Pick<OwedStart, 'occurrence' | 'workflow'>, now: number): Promise<void>;
  /** Whether a seeding is under way or a pair is due. */
  pending(now: number): Promise<boolean>;
  /** The deployed segments' conditions. */
  definitions(): Promise<ReadonlyMap<string, ConditionIR>>;
  /** The same engine with every segment's windows divided by `factor` (fast-forward). */
  scaled(factor: number): SegmentStore;
}

export interface JourneyStore {
  /** Where instances stand, every copy and its engagement, segment sizes. */
  readonly reporting: JourneyReporting;
  /** Who is in each segment. */
  readonly segments: SegmentStore;

  /**
   * Record that the user's data must go (a deleted account): the tombstone every write about
   * the user is conditional on, from here on and for good. Committed before anything is
   * stopped or erased, so an entry that got in before it is found by the erasure and none gets
   * in after it. Idempotent: a second request, or one for a user already erased, changes nothing.
   * With `anonymous`, only a subject still anonymous under the lock a sign-in takes: false, and
   * no tombstone, for one that signed in meanwhile.
   */
  requestErasure(subject: string, at: number, options?: { anonymous?: boolean }): Promise<boolean>;
  /** Users whose erasure was requested and not carried out yet (`'erasing'`), oldest first. */
  pendingErasures(): Promise<string[]>;
  /**
   * Where the user stands: `'none'` (no tombstone), `'erasing'` (requested, their instances
   * being stopped, data still there) or `'erased'` (`forgetUser` went through). Both
   * tombstone states refuse every write about the user; the entry points read this for a fast
   * answer, and the store's conditional writes are the gate itself.
   */
  erasureState(subject: string): Promise<ErasureState>;
  /** The user's journey instances still running, by the entry ledger. */
  runningInstances(subject: string): Promise<RunningInstance[]>;
  /**
   * The runner's admission, before its first observable effect: records that the instance runs
   * (`admitted_at`, kept on replay) — unless the user has an erasure tombstone, in which case
   * nothing is recorded and the runner must not run. Mutually exclusive with `requestErasure`
   * and `forgetUser` for that user (Postgres: the user's advisory lock), so an erasure either
   * finds the instance admitted and stops it, or commits its tombstone first and the admission
   * is refused — never neither.
   *
   * A first admission needs the entry running. An instance already admitted is admitted again
   * whatever the entry's status — the legitimate replay of an instance whose finalisation was
   * cut short after the entry reached its terminal status, which resumes on its own checkpoint
   * and finishes what is left. Never a new attempt's way in: false for a terminal entry never
   * admitted, for an entry no longer in the ledger, for another user's entry, and for an
   * instance whose entry was reclaimed since (`enterJourney` resets the admission with the
   * instance id, so a superseded attempt cannot pass under the id it lost).
   */
  admitInstance(instanceId: string, subject: string): Promise<boolean>;
  /**
   * Erase everything kept about the user — profile, devices, events, wake subscriptions, segment
   * memberships, entries and reporting — and mark the tombstone erased (`erased_at`), which
   * stays: a write that was in flight when the data went cannot bring the user back, and the
   * same id is never reactivated by ingest — which is also why the suppressions go with the
   * rest: nothing is ever sent to the id again, so no opt-out needs keeping. Run only once no
   * instance of theirs runs any more, or one could write some of it back. Idempotent. Mutually
   * exclusive with every write about the user (the user's advisory lock), so the data is gone
   * when this returns — nothing of theirs lands afterwards.
   */
  forgetUser(subject: string, at: number): Promise<void>;

  /**
   * The user opted out of the channel (recorded by an unsubscribe, or set through
   * `/subscriptions`): with a `topic`, an opt-out of that topic or of the whole channel; without
   * one, only the whole channel.
   */
  isSuppressed(subject: string, channel: string, topic?: string): Promise<boolean>;
  /** Every opt-out of the user on the channel: the topics, and `null` for the whole channel. */
  listSuppressions(subject: string, channel: string): Promise<(string | null)[]>;
  /**
   * Set or clear opt-outs, all in one transaction: a suppressed change inserts the row (keeping
   * the earlier of its time and the one already there), an unsuppressed one deletes it. Written whatever the user's
   * erasure state — the caller refuses an erased user first — since an opt-out is never refused.
   * `changes` may be a function of the channel's rows as they stand under the user's lock, so a
   * change that depends on them is computed and written in the same transaction. Answers the
   * rows as they were before.
   */
  updateSuppressions(
    subject: string,
    channel: string,
    changes: SuppressionChanges,
    at: number
  ): Promise<(string | null)[]>;

  /**
   * What the live database lacks against the engine's tables (read-only); a deploy refuses to
   * run while it lists anything.
   */
  checkSchema(): Promise<string[]>;

  /* ---------------------------------- events --------------------------------- */
  /**
   * Append the occurrence; false when its id was already in the log (nothing written). Throws
   * `UserErasedError` for a user with a tombstone, like every write about a user below.
   */
  insertEvent(input: EventInput): Promise<boolean>;
  /**
   * The occurrence as the log holds it: its name, when it happened and its payload. Undefined
   * when the user has no event under that id. A redelivery reads it to act on what was stored
   * the first time, not on what this delivery happens to carry.
   */
  storedEvent(
    subject: string,
    id: string
  ): Promise<{ event: string; ts: number; payload: Record<string, unknown> } | undefined>;
  /**
   * Occurrences of `event` for the user, optionally only those within the window. With
   * `atLeast`, counting may stop there: the result is exact below it and some number ≥ it
   * otherwise — all a `performed(…, { count })` check needs, without counting a heavy user's
   * whole history.
   */
  countEvents(
    subject: string,
    event: string,
    window?: EventWindow,
    atLeast?: number
  ): Promise<number>;
  /* --------------------------------- subjects -------------------------------- */
  /**
   * The subject the ids name, made on first use. With both ids the anonymous subject signs in:
   * it becomes the user in place when the user id is new, and is merged into the user (its rows
   * move, once) when the user id already has a subject. An anonymous id stays with its first
   * user: naming it with another one resolves to that other user and moves nothing.
   */
  resolveSubject(ids: SubjectIds, at: number): Promise<ResolvedSubject>;
  /**
   * The subject a transactional message to `address` belongs to when it names no user (a sign-up
   * code, before the account exists): an anonymous subject of its own, made on first use and the
   * same for the address each time. Nothing merges it into a user who later signs up with the
   * address. Optional: a store without it sends no message without a user.
   */
  addressSubject?(address: string, at: number): Promise<string>;
  /** The subject the ids name, if there is one: nothing is made. A user id wins over a visitor id. */
  findSubject(ids: SubjectIds): Promise<string | undefined>;
  /** The user id that maps to a subject; undefined while it is anonymous. */
  userIdOf(subject: string): Promise<string | undefined>;
  /**
   * Forget anonymous subjects last heard from before `before`, with no device and no journey
   * running: up to `limit` of them, with their ids and everything recorded about them. Answers
   * how many. The engine never calls it: a visitor is kept, as a user is, so their history is
   * there when they sign in. A host that wants idle visitors gone calls it itself.
   */
  pruneAnonymous(before: number, limit: number): Promise<number>;
  /**
   * Forget subjects merged into a user (a visitor who signed in as one) before `before`: up to
   * `limit` of them. They hold nothing; they stay a while only to refuse a write that was on its
   * way. Answers how many.
   */
  pruneMerged?(before: number, limit: number): Promise<number>;
  /**
   * Forget what copies sent before `before` said (`message_content`): up to `limit` of them, the
   * oldest first. Answers how many. The copies themselves, and their opens and clicks, stay.
   */
  pruneMessageContent?(before: number, limit: number): Promise<number>;
  /** Who an instance's entry belongs to now. */
  entryOwner(instanceId: string): Promise<string | undefined>;

  /* --------------------------------- profiles -------------------------------- */
  getProfile(subject: string): Promise<ProfileProps | undefined>;
  /**
   * Merge-patch `props` into the stored profile (a null removes the property) and return the
   * result, atomically: two concurrent identifies cannot lose each other's keys. `at` is when the
   * values were read (now by default): a property written with a later `at` keeps its value, so
   * a redelivered patch cannot undo a newer one.
   */
  mergeProfile(subject: string, props: ProfileProps, at?: number): Promise<ProfileProps>;

  /* ---------------------------------- devices --------------------------------- */
  /** The push devices a subject holds now, most recently registered first. */
  listDevices(subject: string): Promise<PushDevice[]>;
  /**
   * Register a device: one row per token and per device, holding only its current owner. A token
   * registered again moves to whoever registered it last (a phone signed into another account) and
   * to the front of their list; a device's new token replaces its old one. Answers the previous
   * owners, whose device waits must wake.
   */
  upsertDevice(device: DeviceInput): Promise<string[]>;
  /** Forget a token (reported dead by APNs / FCM); the subject it belonged to, if any. */
  removeDevice(token: string): Promise<string | undefined>;
  /**
   * The user signed out on the device: it moves to a new anonymous subject, so it can still be
   * notified as a signed-out install, until the next registration names its owner. Who it
   * belonged to, if anyone.
   */
  unbindDevice(token: string, at: number): Promise<string | undefined>;

  /* --------------------------------- conditions ------------------------------- */
  /**
   * Whether a condition holds for a subject now, in one statement (condition/holds.ts): a
   * journey's branch, wait, goal or exit, a trigger's gate, a date trigger's filter. A segment
   * it names is read as deployed. Throws `ConditionCompileError` on a condition the compiler
   * refuses (an unknown or cyclic segment).
   */
  conditionHolds(question: HoldsQuestion): Promise<boolean>;

  /* ---------------------------- deployed definitions -------------------------- */
  findTriggers(event: string): Promise<TriggerRoute[]>;
  listSegmentTriggers(): Promise<SegmentTriggerRoute[]>;
  /** Date triggers at or past their time (`at <= now`) with a fan-out still to finish, earliest first. */
  dueDateTriggers(now: number): Promise<DueDateTrigger[]>;
  /**
   * The next users (ascending, at most `limit`, past `after`) a date trigger may enter: every
   * known user without a filter, else those it holds for or SQL cannot decide.
   */
  listDateCandidates(page: {
    filter?: ConditionIR | undefined;
    now: number;
    after?: string | undefined;
    limit: number;
  }): Promise<DateCandidate[]>;
  /**
   * Record how far a date trigger's fan-out got: the cursor moves to `after`, `entered` is added
   * to the count, and with `finished` (or `skipped`, the reason it ended without running) the
   * run is over. Only from the place `run` was read at: two sweeps on one run (an overlap, a
   * sweep called by hand) both do the page, the ledger keeps the second from starting anything,
   * and the one that comes back late must not move the cursor back over what the other did since.
   */
  advanceDateRun(
    run: { workflow: string; at: number; after?: string | undefined },
    progress: {
      after?: string | undefined;
      entered?: number;
      finished?: boolean;
      skipped?: 'missed';
      now: number;
    }
  ): Promise<void>;
  /**
   * Launch a deployed broadcast at `at`: its run is written and its route points at it, so the
   * sweep fans it out from then on, as a date trigger's. `revision` is what the confirmed
   * audience was counted with: the workflow's content hash and that of every segment its filter
   * reads, those segments are built on included. `changed` when the live route or one of those
   * segments is another (a deploy moved on since, or this process still serves an older bundle). `running` while another
   * launch of it is not over (one runs at a time), `taken` when an earlier launch, over now, had
   * this very time, `not_deployed` when it has no route (not
   * deployed, or stopped). Optional, with `broadcastRuns` and `cancelBroadcast`: a store without them serves
   * no broadcasts.
   */
  launchBroadcast?(
    workflow: string,
    revision: BroadcastRevision,
    at: number
  ): Promise<'launched' | 'running' | 'not_deployed' | 'changed' | 'taken'>;
  /**
   * How many users `listDateCandidates` would list in all, per raw `time_zone` property (`''`
   * when none): one count rather than a page at a time, for a broadcast's audience. Optional:
   * without it the audience is counted from the pages.
   */
  countDateCandidates?(query: {
    filter?: ConditionIR | undefined;
    now: number;
  }): Promise<Record<string, number>>;
  /** A broadcast's launches, latest first. */
  broadcastRuns?(workflow: string): Promise<BroadcastRun[]>;
  /**
   * End the broadcast's launch that is not over, scheduled or sending: no page after this one
   * starts anyone, and the journeys already started run on. The run as it ended; undefined when
   * none was under way.
   */
  cancelBroadcast?(workflow: string, now: number): Promise<BroadcastRun | undefined>;
  putWorkflowIR(workflow: WorkflowIR): Promise<void>;
  getWorkflowIR(contentHash: string): Promise<WorkflowIR | undefined>;
  /**
   * The (workflow, hash) pairs with a `running` entry, each with its count: what a deploy must
   * keep serving (`checkInFlight`).
   */
  runningPins(): Promise<RunningPin[]>;
  /**
   * Swap the routing tables (segments, event triggers, segment triggers) for
   * the bundle's — atomically, so a concurrent ingest never sees them half
   * empty. Workflow bodies are stored separately (`putWorkflowIR`) because they
   * are content-addressed and outlive the routes that point at them.
   *
   * With `version` — a forced apply of the code's own bundle (`POST /bundle/deploy`) — the
   * version is recorded too, unconditionally and in the same transaction, so the live version
   * always names the code the routes came from. Without it (a hand-posted `POST /deploy`) the
   * recorded version stays as it was: that bundle holds until a newer code version applies its own.
   */
  replaceRoutes(bundle: BundleIR, version?: BundleVersion): Promise<void>;
  /**
   * The Worker version whose bundle the routes came from, when one put them there (through
   * `replaceRoutesIfNewer`, or a forced `replaceRoutes` with a version). Read from the database
   * itself, not a cache in front of it.
   */
  liveBundleVersion(): Promise<BundleVersion | undefined>;
  /**
   * `replaceRoutes`, only when `version` is newer than the live one, recorded in the same
   * transaction: two versions serving side by side during a rollout cannot leave the older one's
   * routes in force. False, with nothing written, when a version as new or newer is live.
   */
  replaceRoutesIfNewer(bundle: BundleIR, version: BundleVersion): Promise<boolean>;

  /* ------------------------------- entry ledger ------------------------------- */
  /**
   * Record the entry under the workflow's re-entry policy (`entry.reentry`), one row per entry.
   * The same occurrence is never entered twice: its live row makes the attempt a `duplicate`,
   * its 'failed' row is reclaimed. A new occurrence is decided on the user's other entries of
   * the workflow, 'failed' ones left out (an outage, not a journey: they neither block nor start
   * a cooldown): `never` refuses once any exists, `after_exit` while one is still running, and a
   * `cooldown` while one entered less than it before (by `ts`); otherwise a new row. Atomic under
   * concurrent ingests: of two racing attempts the policy admits exactly the ones it would admit
   * one after the other.
   */
  enterJourney(entry: EntryInput): Promise<EntryOutcome>;
  removeEntry(instanceId: string): Promise<void>;
  setEntryStatus(instanceId: string, status: string): Promise<void>;
  /**
   * The entry the occurrence made in the workflow, as it stands, read from the database itself;
   * undefined if it made none.
   */
  getEntry(workflow: string, subject: string, occurrence: string): Promise<EntryState | undefined>;
  /**
   * Running entries no runner has admitted, claimed before `claimedBefore` (epoch ms), oldest
   * first: candidates for a start that was lost between the claim and the platform's create.
   */
  unadmittedEntries(claimedBefore: number, limit: number): Promise<UnadmittedEntry[]>;
  /**
   * Mark a lost start `failed`: a retry of the occurrence reclaims it, and it no longer blocks
   * the next entry the policy allows. Only while the entry is
   * still running and unadmitted under this instance id; false when it moved on meanwhile.
   */
  failUnadmittedEntry(instanceId: string): Promise<boolean>;
  /**
   * Running entries whose runner admitted itself before `admittedBefore` (epoch ms): candidates
   * for an instance the platform ended without the run finalizing its entry. A sample of at most
   * `limit`, in no fixed order — ordered by age, the oldest entries still legitimately running
   * (a long wait) would fill every batch and a lost one behind them would never be reached.
   */
  admittedEntries(admittedBefore: number, limit: number): Promise<AdmittedEntry[]>;
  /**
   * Mark an admitted entry whose instance ended without finalizing `failed`, so it no longer
   * counts as running and the next trigger the policy allows enters again. Only while the entry is still running and admitted under this instance
   * id: a run that finalized meanwhile keeps its status, and a reclaim its new attempt; false
   * then.
   */
  failAdmittedEntry(instanceId: string): Promise<boolean>;
  /** Execution starts and wake callbacks, for a runtime that submits its starts (AWS). */
  readonly executions: ExecutionRegistry;

  /* ------------------------------ wake subscriptions --------------------------- */
  /** Distinct wake handles registered for (user, event). */
  findWakeHandles(subject: string, event: string): Promise<string[]>;
  /** Register the handle for each event; repeated registrations are idempotent. */
  subscribe(handle: string, subject: string, events: readonly string[], ts: number): Promise<void>;
  /** Drop every registration the handle holds. */
  unsubscribe(handle: string): Promise<void>;
}

export {
  type AudienceByTimeZone,
  broadcastAudienceByTimeZone,
  countBroadcastAudience,
} from './audience';
export { PostgresJourneyStore } from './postgres';
export { PostgresReporting } from './postgres-reporting';
export {
  DEFAULT_SCHEMA,
  TABLES,
  renderDrizzleSchema,
  renderPostgresDdl,
  type TableSpec,
  type UniqueConstraintSpec,
} from './tables';
export type { PostgresJourneyStoreOptions, SqlClientLike } from './postgres';
export type { OwedStart, SegmentChanges, TransitionResult } from './segments';
export type { HoldsQuestion } from '../condition/holds';

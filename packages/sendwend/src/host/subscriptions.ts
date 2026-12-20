import { DEVICES_UPDATED_EVENT, profileUpdatedEvent } from '../engine/condition';
import { RECIPIENT_PROPERTY } from '../engine/recipient';
import { type JourneyStore, type SuppressionChange, UserErasedError } from '../store/index';
import { TS_ERROR, isNonEmptyString, isPlainObject, isValidTs } from './batch';
import {
  SUBSCRIPTION_CHANNELS,
  type SubscriptionChannel,
  resolveMessageOwner,
  wakeSubscribers,
} from './ingest';
import type { JourneyEnv } from './platform';

/**
 * `POST /subscriptions/unsubscribe` and `POST /subscriptions/subscribe`: the two writes of a
 * user's subscriptions, one entry or many per request. Each entry names whose subscription and
 * which channel — a user and a channel, or one of the user's copies, which names both — so a
 * request never relies on a default to say what it changes.
 *
 * The two are separate on purpose: an import of opt-outs from another system, or an
 * unsubscribe button, calls `unsubscribe`, which can only take mail away, never send it again.
 */

/** The most entries one request takes; the client splits a longer array. */
export const MAX_SUBSCRIPTION_ENTRIES = 1000;

/** A user's channel, or one topic on it. */
export interface UserSubscriptionEntry {
  userId: string;
  channel: SubscriptionChannel;
  /** A declared topic; omitted for the whole channel. */
  topic?: string | undefined;
  /**
   * `unsubscribe` only: when the user opted out (epoch ms), now when omitted — an import keeps
   * the date the old system recorded. Of two times for the same opt-out, the earlier stays.
   */
  at?: number | undefined;
}

/**
 * The recipient of one copy, on the channel and topic that copy went out with: for a preference
 * page opened from an email or a push without a sign-in. The id is the capability, as `/t/u`
 * trusts it. `all` takes the whole channel instead of the copy's topic.
 */
export interface MessageSubscriptionEntry {
  messageId: string;
  all?: boolean | undefined;
  at?: number | undefined;
}

export type SubscriptionEntry = UserSubscriptionEntry | MessageSubscriptionEntry;

export type SubscriptionDirection = 'unsubscribe' | 'subscribe';

/** Why an entry changed nothing: its user was erased, or its message names no topic copy. */
export type SkipReason = 'erased' | 'unknown_message';

export interface SubscriptionChangeResult {
  ok: true;
  /** How many entries were applied (an entry that was already so counts: it holds now). */
  applied: number;
  /** The entries left alone, by their position in the request. */
  skipped: { index: number; reason: SkipReason }[];
}

export interface SubscriptionEntryIssue {
  path: string;
  message: string;
}

const USER_FIELDS = new Set(['userId', 'channel', 'topic', 'at']);
const MESSAGE_FIELDS = new Set(['messageId', 'all', 'at']);

/**
 * A request body as it arrives over HTTP: `{ entries: [...] }`, untrusted JSON read field by
 * field. The whole request is refused when any entry is wrong, with every issue's path (`[3].topic`),
 * so nothing of a bad import lands. Every topic must be one the bundle declares.
 */
export function parseSubscriptionEntries(
  body: unknown,
  direction: SubscriptionDirection,
  topics: readonly string[]
): { ok: true; entries: SubscriptionEntry[] } | { ok: false; issues: SubscriptionEntryIssue[] } {
  if (!isPlainObject(body) || !Array.isArray(body.entries)) {
    return { ok: false, issues: [{ path: 'entries', message: 'must be an array' }] };
  }
  const raw: unknown[] = body.entries;
  if (raw.length === 0) {
    return { ok: false, issues: [{ path: 'entries', message: 'must not be empty' }] };
  }
  if (raw.length > MAX_SUBSCRIPTION_ENTRIES) {
    return {
      ok: false,
      issues: [
        { path: 'entries', message: `at most ${MAX_SUBSCRIPTION_ENTRIES} entries per request` },
      ],
    };
  }
  const known = new Set(topics);
  const issues: SubscriptionEntryIssue[] = [];
  const entries: SubscriptionEntry[] = [];
  raw.forEach((value, index) => {
    const at = (field: string) => `[${index}]${field === '' ? '' : `.${field}`}`;
    const issue = (field: string, message: string) => issues.push({ path: at(field), message });
    if (!isPlainObject(value)) {
      issue('', 'must be an object');
      return;
    }
    const before = issues.length;
    if (value.at !== undefined) {
      if (direction === 'subscribe') issue('at', 'only an unsubscribe takes a time');
      else if (!isValidTs(value.at)) issue('at', TS_ERROR.replace(/^ts must be/, 'must be'));
    }
    const time = direction === 'unsubscribe' && isValidTs(value.at) ? value.at : undefined;
    if ('messageId' in value) {
      for (const field of Object.keys(value)) {
        if (!MESSAGE_FIELDS.has(field)) {
          issue(
            field,
            field === 'userId' || field === 'channel' || field === 'topic'
              ? 'the message names it: pass either messageId or userId and channel'
              : 'unknown field'
          );
        }
      }
      if (!isNonEmptyString(value.messageId)) issue('messageId', 'must be a non-empty string');
      if (value.all !== undefined && typeof value.all !== 'boolean') {
        issue('all', 'must be a boolean');
      }
      if (issues.length === before) {
        entries.push({
          messageId: value.messageId as string,
          ...(value.all === true ? { all: true } : {}),
          ...(time === undefined ? {} : { at: time }),
        });
      }
      return;
    }
    for (const field of Object.keys(value)) {
      if (!USER_FIELDS.has(field)) issue(field, 'unknown field');
    }
    if (!isNonEmptyString(value.userId)) issue('userId', 'must be a non-empty string');
    if (value.channel === undefined) {
      issue('channel', `required: ${SUBSCRIPTION_CHANNELS.map((c) => `'${c}'`).join(' or ')}`);
    } else if (!(SUBSCRIPTION_CHANNELS as readonly unknown[]).includes(value.channel)) {
      issue('channel', 'not a subscription channel');
    }
    if (value.topic !== undefined) {
      if (typeof value.topic !== 'string') issue('topic', 'must be a string');
      else if (!known.has(value.topic)) issue('topic', 'not a declared topic');
    }
    if (issues.length === before) {
      entries.push({
        userId: value.userId as string,
        channel: value.channel as SubscriptionChannel,
        ...(value.topic === undefined ? {} : { topic: value.topic as string }),
        ...(time === undefined ? {} : { at: time }),
      });
    }
  });
  return issues.length > 0 ? { ok: false, issues } : { ok: true, entries };
}

/** Who and what one entry changes, its copy (if any) looked up. */
async function resolveEntry(
  store: JourneyStore,
  entry: SubscriptionEntry
): Promise<
  { subject: string; channel: SubscriptionChannel; topic: string | null } | 'unknown_message'
> {
  if ('messageId' in entry) {
    const owner = await resolveMessageOwner(store, entry.messageId);
    if (owner === undefined) return 'unknown_message';
    return {
      subject: owner.subject,
      channel: owner.message.channel,
      topic: entry.all === true ? null : owner.message.topic,
    };
  }
  // An opt-out imported for a user not seen yet still holds when they arrive
  const { subject } = await store.resolveSubject({ userId: entry.userId }, Date.now());
  return { subject, channel: entry.channel, topic: entry.topic ?? null };
}

/**
 * The opt-out rows that make one entry hold.
 *
 * - unsubscribe, a topic: that topic's row; the whole channel: the channel-wide row. Rows already
 *   there stay (the earlier time is kept), so an import run twice changes nothing.
 * - subscribe, the whole channel: every opt-out on the channel goes, the channel-wide row and
 *   each topic's — "subscribe to all" means every topic arrives again.
 * - subscribe, a topic: that topic's row goes. Under a channel-wide opt-out the topic would still
 *   not arrive, so the channel-wide row is replaced by one row for each other declared topic:
 *   this topic arrives, and nothing else the user had stopped does.
 */
function changesFor(
  direction: SubscriptionDirection,
  topic: string | null,
  current: readonly (string | null)[],
  topics: readonly string[]
): SuppressionChange[] {
  if (direction === 'unsubscribe') return [{ topic, suppressed: true }];
  if (topic === null) return current.map((row) => ({ topic: row, suppressed: false }));
  const changes: SuppressionChange[] = [{ topic, suppressed: false }];
  if (current.includes(null)) {
    changes.push({ topic: null, suppressed: false });
    for (const other of topics) {
      if (other !== topic && !current.includes(other)) {
        changes.push({ topic: other, suppressed: true });
      }
    }
  }
  return changes;
}

/**
 * A change of the channel-wide opt-out is a change of reachability: wake the waits reading it,
 * both ways, as `setSubscriptions` does. Email waits key on the address property, push waits on
 * the device channel.
 */
async function wakeReachability(
  env: JourneyEnv,
  store: JourneyStore,
  subject: string,
  channel: SubscriptionChannel
): Promise<void> {
  const wake =
    channel === 'push'
      ? DEVICES_UPDATED_EVENT
      : profileUpdatedEvent(RECIPIENT_PROPERTY.email ?? 'email');
  await wakeSubscribers(env, store, subject, [wake]);
}

/**
 * Apply parsed entries in order, each user's channel in one transaction. An erased user, or a
 * message that names no topic copy, is skipped and reported by position rather than failing the
 * rest: an import of thousands is not undone by one account deleted since the export. Every
 * entry is idempotent, so a request that fails part way can be sent again whole.
 */
export async function changeSubscriptions(
  env: JourneyEnv,
  store: JourneyStore,
  direction: SubscriptionDirection,
  entries: readonly SubscriptionEntry[],
  topics: readonly string[],
  now = Date.now()
): Promise<SubscriptionChangeResult> {
  const result: SubscriptionChangeResult = { ok: true, applied: 0, skipped: [] };
  for (const [index, entry] of entries.entries()) {
    const target = await resolveEntry(store, entry);
    if (target === 'unknown_message') {
      result.skipped.push({ index, reason: 'unknown_message' });
      continue;
    }
    const { subject, channel, topic } = target;
    if ((await store.erasureState(subject)) !== 'none') {
      result.skipped.push({ index, reason: 'erased' });
      continue;
    }
    let current: readonly (string | null)[];
    try {
      // Read and written under the user's lock: two subscribes to different topics under a
      // channel-wide opt-out each see the other's rows, and neither undoes the other
      current = await store.updateSuppressions(
        subject,
        channel,
        (rows) => changesFor(direction, topic, rows, topics),
        entry.at ?? now
      );
    } catch (error) {
      // Erased between the check and the write
      if (error instanceof UserErasedError) {
        result.skipped.push({ index, reason: 'erased' });
        continue;
      }
      throw error;
    }
    result.applied++;
    const wasAll = current.includes(null);
    const isAll = direction === 'unsubscribe' ? wasAll || topic === null : false;
    if (wasAll !== isAll) await wakeReachability(env, store, subject, channel);
  }
  return result;
}

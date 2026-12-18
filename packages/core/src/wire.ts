/**
 * Wire types shared between producers (`JourneyClient`, queues) and the journey host.
 * Pure TypeScript types and constants — zero runtime dependencies.
 */

export type Scalar = string | number | boolean;

/** Profile properties in the store and on the wire: flat scalars, or `null` to remove one. */
export type ProfileProps = Record<string, Scalar | null>;

/** One event inside a `JourneyBatch`. */
export interface BatchEvent {
  event: string;
  payload?: Record<string, unknown> | undefined;
  /** The occurrence's identity: a redelivered batch records it once. */
  id?: string | undefined;
  ts?: number | undefined;
}

/**
 * One producer report as a single unit: what the user's profile now says and what they just did.
 * The profile is merged before the first event, so a journey an event starts always finds the
 * recipient that report knew about, whichever transport carried it and whatever arrived around
 * it. The same shape travels over HTTP (`POST /ingest`) and through a queue.
 */
export interface JourneyBatch {
  /** The signed-in user. With `visitorId` too, that visitor is this user: they merge, once. */
  userId?: string | undefined;
  /** The visitor before sign-in: a stable id for one client, renewed when a user signs out. */
  visitorId?: string | undefined;
  profile?: ProfileProps | undefined;
  /**
   * When the profile was read (epoch ms), the Worker's clock when omitted. A property written
   * later stays: a redelivered batch cannot put an old address back.
   */
  at?: number | undefined;
  events?: readonly BatchEvent[] | undefined;
}

export interface IdentifyResult {
  woke: number;
  started: string[];
}

export interface IngestResult {
  /** The occurrence's identity: the caller's `id`, or the one minted for it. */
  id: string;
  /** False when that id was already in the log: nothing was written this time. */
  stored: boolean;
  woke: number;
  started: string[];
}

export interface BatchResult {
  profile?: IdentifyResult;
  events: IngestResult[];
}

export interface DeployResult {
  /** False when the version already live was newer or the same (auto-deploy on a rollout). */
  applied: boolean;
  workflows: number;
  eventTriggers: number;
  segmentTriggers: number;
  dateTriggers: number;
  segments: number;
  unrouted: string[];
  /** Journeys that will fail if `?force=1` forced a bundle that broke in-flight pins. */
  brokenInFlight?: readonly string[];
}

/** Channels that carry subscription opt-outs (topic × channel, plus channel-wide). */
export const SUBSCRIPTION_CHANNELS = ['email', 'push'] as const;
export type SubscriptionChannel = (typeof SUBSCRIPTION_CHANNELS)[number];

/** One channel's subscription state: `all` (channel-wide) and each declared topic. */
export interface ChannelSubscriptions<T extends string = string> {
  /** False once the user opted out of the whole channel (masks every topic while false). */
  all: boolean;
  /** Each declared topic's own flag: false once opted out of that topic on this channel. */
  topics: Record<T, boolean>;
}

/** A user's subscriptions across every subscription channel. */
export type Subscriptions<T extends string = string> = Record<
  SubscriptionChannel,
  ChannelSubscriptions<T>
>;

/** Patch for one channel: omitted fields stay as they are. */
export interface ChannelSubscriptionsPatch<T extends string = string> {
  all?: boolean | undefined;
  topics?: Partial<Record<T, boolean>> | undefined;
}

/** Patch for `PUT /subscriptions/:userId` and `PUT /subscriptions/by-message/:messageId`. */
export type SubscriptionsPatch<T extends string = string> = Partial<
  Record<SubscriptionChannel, ChannelSubscriptionsPatch<T>>
>;

/** The message copy a preference page was opened from (`/subscriptions/by-message/:messageId`). */
export interface MessageOrigin<T extends string = string> {
  channel: SubscriptionChannel;
  topic: T;
}

/** Subscriptions resolved by message id: the user's record plus the copy that linked to the page. */
export interface MessageSubscriptions<T extends string = string> extends Subscriptions<T> {
  message: MessageOrigin<T>;
}

/**
 * One entry of `subscriptions.unsubscribe` / `subscriptions.subscribe`: a user's channel (or one
 * topic on it), named in full — the channel is never a default.
 */
export interface UserSubscriptionEntry<T extends string = string> {
  userId: string;
  channel: SubscriptionChannel;
  /** A declared topic; omitted for the whole channel. */
  topic?: T | undefined;
}

/**
 * The recipient of one message copy, on the channel and topic that copy went out with (a
 * preference page opened from an email or a push). `all` takes the copy's whole channel.
 */
export interface MessageSubscriptionEntry {
  messageId: string;
  all?: boolean | undefined;
}

/** When the user opted out (epoch ms): an import keeps the old system's date. Unsubscribe only. */
export interface UnsubscribedAt {
  at?: number | undefined;
}

export type UnsubscribeEntry<T extends string = string> =
  | (UserSubscriptionEntry<T> & UnsubscribedAt)
  | (MessageSubscriptionEntry & UnsubscribedAt);

export type SubscribeEntry<T extends string = string> =
  | UserSubscriptionEntry<T>
  | MessageSubscriptionEntry;

/** What `POST /subscriptions/unsubscribe` and `/subscriptions/subscribe` answer. */
export interface SubscriptionChangeResult {
  ok: true;
  /** Entries applied (one that already held counts). */
  applied: number;
  /**
   * Entries left alone, by position in the array passed to the client: the user was erased, or
   * the message names no topic copy (never sent, transactional, or erased with its user).
   */
  skipped: { index: number; reason: 'erased' | 'unknown_message' }[];
}

/** The most entries `POST /subscriptions/(un)subscribe` takes; the client splits longer arrays. */
export const MAX_SUBSCRIPTION_ENTRIES = 1000;

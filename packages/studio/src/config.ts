import type {
  DiscordTemplate,
  EmailConfig,
  EmailTemplate,
  PushTemplate,
  SegmentIR,
  SlackTemplate,
  WorkflowIR,
} from 'sendwend';

/**
 * The studio's own types: the stats source it reads numbers from
 * (`workflow.stats.ts`, `defineStats`) and the shape the app receives from the
 * dev server. The project itself is `sendwend`'s `defineConfig({...})`
 * in workflow.config.ts — the studio reads it, it defines nothing of its own.
 */

/** Node id → how many users currently sit on that node. */
export type NodeStats = Record<string, number>;

/** Per-workflow totals for the list and metrics views. */
/** A broadcast's audience as the host's preview counts it. */
export interface BroadcastAudience {
  audience: number;
  /** How many of it are in each `time_zone` (`''`: none set, or not a time zone). */
  timeZones?: Record<string, number>;
  /** When it was counted, ISO 8601. */
  countedAt: string;
}

/** One launch of a broadcast, as the host's `GET /broadcasts/:id` describes it. */
export interface BroadcastRunReport {
  /** When it starts (or started), ISO 8601. */
  at: string;
  status: 'scheduled' | 'sending' | 'done' | 'canceled' | 'missed';
  /** `deploy` when a deploy ended it (its audience changed, or it was stopped or taken out). */
  canceledBy?: 'deploy';
  /** Journeys started so far. */
  entered: number;
  /** When it ended, ISO 8601: done, canceled or missed. */
  finishedAt?: string;
}

export interface WorkflowReport {
  /** The workflow's id, matching `WorkflowIR.id`. */
  id: string;
  entered: number;
  completed: number;
  /** Reached the goal (a conversion). */
  converted: number;
  /** Currently in flight. */
  active: number;
  /** Runs that ended in an error; the list badges a non-zero count. */
  failed?: number;
  /** Messages delivered; rates below are computed against it. */
  delivered?: number;
  opened?: number;
  clicked?: number;
  /** Recent daily counts, oldest first — drives the sparklines in the list. */
  series?: {
    entered?: number[];
    delivered?: number[];
    opened?: number[];
    clicked?: number[];
    converted?: number[];
  };
}

/* ------------------------------ Overview query ------------------------------ */

/**
 * The channel dimension analytics reports on.
 *
 * Deliberately *not* the DSL's `ChannelIR`. That enum says what the author
 * asked for ("send a push"); this says where the message actually landed, and
 * the two do not line up: one `push` node fans out to iOS and Android, whose
 * delivery and open behaviour differ enough that reading them summed hides the
 * problem you opened this page to find. Going the other way, a project can
 * report on a transport the DSL has no builder for yet — a webhook — without
 * the IR having to grow a node type first.
 *
 * So the mapping is many-to-many and belongs to whoever measures delivery, not
 * to the compiler. In-product surfaces (`in_app`, `survey`) are absent on
 * purpose: they have no transport receipt, no open pixel and no unsubscribe,
 * so none of the funnel below is defined for them.
 */
export type MetricChannel =
  | 'email'
  | 'push_ios'
  | 'push_android'
  | 'push_web'
  | 'slack'
  | 'discord'
  | 'sms'
  | 'webhook';

/** Every channel, in the order the studio's pickers list them. */
export const METRIC_CHANNELS = [
  'email',
  'push_ios',
  'push_android',
  'push_web',
  'slack',
  'discord',
  'sms',
  'webhook',
] as const satisfies readonly MetricChannel[];

/** Bucket width for a time series. */
export type Granularity = 'day' | 'week' | 'month';

/**
 * What every Overview panel is scoped by. Dates are ISO `YYYY-MM-DD` and both
 * ends are inclusive — a report reads "Aug 21 to Sep 19", not "up to but
 * excluding Sep 20".
 */
export interface StatsRange {
  from: string;
  to: string;
  /** Absent means every channel that reaches the person, summed: not Slack or Discord posts. */
  channel?: MetricChannel;
}

/** A range plus the bucket width, for the time series behind the chart cards. */
export interface MetricsQuery extends StatsRange {
  granularity: Granularity;
}

/**
 * One bucket of a workflow's delivery funnel.
 *
 * `sent` and `delivered` are two different facts and the UI shows both: sent is
 * what we handed the transport, delivered is what it accepted. The gap between
 * them is the bounce rate, which is invisible if you only keep one of them —
 * which is why `delivered` was not simply renamed when the Sent card arrived.
 *
 * Opens and clicks carry an optional human/machine split. Not every transport
 * can tell the two apart — most have nothing to tell apart — so the halves are
 * optional, and the studio plots three lines only for a query whose every
 * bucket reports them. Where they are reported, `opened` must equal
 * `openedHuman + openedMachine` and `clicked` its own pair: the studio rates
 * all three against one denominator so the lines add up on screen, and a
 * source that recounts the halves independently would draw a chart that
 * visibly does not.
 */
export interface MetricPoint {
  /** Bucket start, ISO `YYYY-MM-DD`; used verbatim on the x axis. */
  date: string;
  sent: number;
  delivered: number;
  opened: number;
  /**
   * Opens a person caused. The rest is infrastructure: Apple's Mail Privacy
   * Protection prefetches the tracking pixel for everything it relays, whether
   * or not the mail is ever read, and Gmail's image proxy caches it — which is
   * why a raw open rate has been unusable as a measure of attention since 2021.
   */
  openedHuman?: number;
  /** Opens attributed to a proxy, relay or scanner rather than a reader. */
  openedMachine?: number;
  clicked: number;
  /** Clicks a person caused. */
  clickedHuman?: number;
  /** Clicks attributed to a link prefetcher or a security scanner following links. */
  clickedMachine?: number;
  /** Users who entered the workflow in this bucket: the conversion rate's denominator. */
  entered: number;
  /**
   * Of the users who entered in this bucket, those who reached the goal — counted against their
   * entry, not the day they converted, so `converted / entered` is a share of one cohort and
   * never passes 100%.
   */
  converted: number;
}

/** One destination URL and how often it was clicked over the queried range. */
export interface LinkStat {
  /** The URL as it appears in the message, before any click-tracking rewrite. */
  url: string;
  clicks: number;
}

/**
 * One message node's funnel over the queried range.
 *
 * Identity is the node id, not the template: the same template sent twice in a
 * flow is two rows, because "which send underperforms" is the question this
 * table answers. No display name here — the studio already holds the IR and the
 * template registries, so it resolves the label itself and this stays about
 * numbers.
 */
export interface MessageStat {
  /** IR node id (the structural path), pinpointing the send site. */
  nodeId: string;
  /** Template registry key; the row links to it. */
  template: string;
  /** `push` for a push step none of whose people in the range had a device, so nothing landed anywhere. */
  channel: MetricChannel | 'push';
  /** Copies that went out (a push, one per device); a step that skipped the person is not one. */
  sent: number;
  /** Accepted by the transport — `sent` minus bounces. */
  delivered: number;
  opened: number;
  clicked: number;
  /** Opt-outs attributed to this send. */
  unsubscribed: number;
  /**
   * People the step reached and sent nothing: no device for a push, opted out of its topic or
   * channel. `reached` is everyone the step reached in the range, once each, skipped or not: the
   * share's denominator. Set on one row of the send site (its first channel); absent where it
   * skipped no one, or the source does not report skips.
   */
  skipped?: { noDevice: number; optedOut: number; reached: number };
}

/**
 * How many users a segment currently holds, and how that has moved.
 *
 * A segment's definition is code, but its size is not derivable from code at
 * all — it is a fact about the user base, and the only thing that tells you
 * whether a condition matches the population you meant.
 */
export interface SegmentReport {
  /** The segment's id, matching `SegmentIR.id`. */
  id: string;
  /** Users in the segment right now. */
  size: number;
  /** Recent daily sizes, oldest first — drives the sparkline in the list. */
  series?: number[];
}

/**
 * One person in the audience. `id` and the timestamps are the columns every
 * project has; everything else it knows about them lives in `properties`,
 * because a profile's shape is the user's schema, not ours.
 */
export interface Profile {
  id: string;
  email?: string;
  /** ISO timestamp; rendered as a date. */
  createdAt?: string;
  /** Whatever the project stores — the same keys the DSL's `u.xxx` references. */
  properties?: Record<string, unknown>;
}

/** One page of profiles, plus the total so the UI can say "showing N of M". */
export interface ProfilePage {
  profiles: Profile[];
  total: number;
}

/** Paging window for a profile query. */
export interface ProfileQuery {
  limit: number;
  offset: number;
}

/**
 * One person as the People list shows them: the profile, plus what the engine knows about their
 * activity. Every activity field is optional; the list leaves a column blank without it.
 */
export interface Person extends Profile {
  /** ISO timestamp of the last event seen from them. */
  lastSeenAt?: string;
  /** Workflows they are in right now, of all they have entered. */
  journeys?: { active: number; total: number };
  /** Messages sent to them, and how many were opened, clicked or never delivered. */
  messages?: {
    sent: number;
    opened: number;
    clicked: number;
    undelivered?: number;
    /** Push steps that skipped them for want of a device: not counted in `sent`. */
    noDevice?: number;
  };
  /** Topics or channels they opted out of. */
  optedOut?: string[];
  /**
   * Whether they can get email, as far as anything recorded can tell (`emailSubscriptionStatus`).
   * Absent when the source does not report it; the list then shows `optedOut` alone.
   */
  emailSubscription?: EmailSubscription;
  /** Segments they are in right now, the latest joined first; `since` is an ISO timestamp. */
  segments?: { id: string; since?: string }[];
}

/**
 * One thing that happened to a person, for their timeline (after Sendwend's console):
 * an event they sent, a workflow they entered or left, a message and what became of it.
 * `at` is an ISO timestamp; `workflow` is the workflow's id, `name` its display name.
 */
export type TimelineItem =
  | { kind: 'event'; at: string; name: string; payload: Record<string, unknown> }
  | { kind: 'entered'; at: string; workflow: string; name: string; instanceId: string }
  /** Reached the goal and went on (`exitOnMatch: false`); one that ended the run is `finished`. */
  | { kind: 'converted'; at: string; workflow: string; name: string }
  | {
      kind: 'finished';
      at: string;
      workflow: string;
      name: string;
      status: string;
      converted: boolean;
    }
  | {
      kind: 'message';
      at: string;
      workflow: string;
      template: string;
      channel: string;
      nodeId: string;
      status: string;
      reason: string | null;
      /** The copy's id, which opens it on the Messages page (`StatsSource.message`). */
      messageId?: string;
    }
  | {
      kind: 'opened';
      at: string;
      template: string;
      channel: string;
      machine: boolean;
      userAgent: string | null;
      country: string | null;
    }
  | { kind: 'clicked'; at: string; template: string; url: string; machine: boolean }
  | { kind: 'unsubscribed'; at: string; template: string; topic: string | null }
  | { kind: 'device'; at: string; platform: string; token: string }
  | { kind: 'not_entered'; at: string; workflow: string; name: string; reason: string };

/** Someone a test push can be sent to, with the devices registered to them, the latest first. */
export interface DeviceOwner {
  /** The app's user id. */
  id: string;
  name?: string;
  email?: string;
  devices: {
    /** The provider's token (a browser's: its subscription as JSON). Stays on the dev server. */
    token: string;
    /** `ios`, `android` or `web`, as the app registered it. */
    platform: string;
    /** ISO timestamp of its last registration. */
    updatedAt?: string;
  }[];
}

/** A People query: a page, optionally narrowed by text, by segment and by email status. */
export interface PeopleQuery extends ProfileQuery {
  /** Matches name, email or user id. */
  search?: string;
  /** Only members of this segment, by id. */
  segment?: string;
  /** Only people whose `emailSubscription.status` is this one; everyone when absent. */
  emailStatus?: EmailSubscriptionStatus;
}

/* --------------------------- Email subscription --------------------------- */

/**
 * Where a person stands with email, the whole channel (an opt-out of a single topic leaves it
 * open; those are in `optedOut`). Sendwend's `suppression` table is the only source:
 *
 * - `unsubscribed`: Sendwend holds their opt-out of all email (a `suppression` row for the email
 *   channel with no topic), so the engine sends them nothing but transactional email.
 * - `subscribed`: no such opt-out, and their profile has an email address: the engine would email
 *   them.
 * - `unknown`: no such opt-out and no email address, so there is nowhere to send and the status
 *   does not apply.
 */
export type EmailSubscriptionStatus = 'unsubscribed' | 'subscribed' | 'unknown';

export const EMAIL_SUBSCRIPTION_STATUSES = [
  'unsubscribed',
  'subscribed',
  'unknown',
] as const satisfies readonly EmailSubscriptionStatus[];

export interface EmailSubscription {
  status: EmailSubscriptionStatus;
  /** ISO time of the opt-out of all email, when `unsubscribed`. */
  since?: string;
}

/** The status from the two facts it rests on; `postgresStats` computes the same in SQL. */
export function emailSubscriptionStatus(facts: {
  /** Sendwend holds an opt-out of all email for them. */
  optedOut: boolean;
  /** Their email address, as the profile holds it. */
  email: unknown;
}): EmailSubscriptionStatus {
  if (facts.optedOut) return 'unsubscribed';
  return typeof facts.email === 'string' && facts.email !== '' ? 'subscribed' : 'unknown';
}

/**
 * The People page's email filter as it arrives (a JSON argument over HTTP): one of the statuses,
 * or undefined for everyone (`'all'` or absent). Anything else is refused rather than read as
 * everyone, or as a guess at a status.
 */
export function parseEmailStatusFilter(value: unknown): EmailSubscriptionStatus | undefined {
  if (value === undefined || value === null || value === 'all') return undefined;
  if ((EMAIL_SUBSCRIPTION_STATUSES as readonly unknown[]).includes(value)) {
    return value as EmailSubscriptionStatus;
  }
  throw new Error(
    `emailStatus must be one of ${EMAIL_SUBSCRIPTION_STATUSES.join(', ')} or 'all', not ${JSON.stringify(value)}`
  );
}

/** One page of people, plus the total that matches the query. */
export interface PeoplePage {
  people: Person[];
  total: number;
}

/** How the engine itself ran, over a whole range or in one day of it. */
export interface PerformanceTotals {
  /** Events received, by the events' own time. */
  events: number;
  /** Every event up to the end of this day (or range), the growth curve. */
  eventsTotal: number;
  /** Message copies sent; a push is one per device. */
  messages: number;
  /** Copies the transport settled without delivering. */
  undelivered: number;
  /** Workflow runs that died (an outage, a bug). */
  failedRuns: number;
  /**
   * Latencies in real milliseconds, never stretched by a fast-forwarded `timeScale`. Null when
   * nothing was measured: an idle day has no latency, and 0 would read as a perfect one.
   *
   * Start: a trigger claimed its entry → the run began. Send: the message was prepared → the
   * transport accepted it, retries included.
   */
  startP50: number | null;
  startP95: number | null;
  sendP50: number | null;
  sendP95: number | null;
}

/**
 * The range as a whole and day by day, every day present, oldest first. The totals come from the
 * source because percentiles do not add up: a range's p95 is not the mean of its days'.
 */
export interface PerformanceReport {
  totals: PerformanceTotals;
  days: (PerformanceTotals & { /** ISO `YYYY-MM-DD`. */ date: string })[];
}

/**
 * How email is landing, over a whole range or in one day of it. Sending, delivery and opt-outs are
 * Sendwend's own facts. Bounces and complaints are what the mailbox providers answered later: the
 * studio reads them from the provider's suppression list (Resend, Cloudflare Email Service, SES),
 * where every address that bounced hard or complained lands, whether or not the project takes the
 * provider's reports. They are null where nobody reported them, which is not a zero.
 */
export interface DeliverabilityTotals {
  /** Emails handed to the transport. */
  sent: number;
  /** Of those, the ones it accepted. */
  delivered: number;
  /** Addresses that bounced for good: they do not exist, or refuse mail. */
  bouncedHard: number | null;
  /** Temporary bounces (a full mailbox, a server that was down); null where not reported. */
  bouncedSoft: number | null;
  /** Recipients who marked a message as spam. */
  complained: number | null;
  /** Recipients who unsubscribed from a message (its topic, or all email). */
  unsubscribed: number;
  /**
   * People the engine will not email at the end of the day or range: opted out of all email, plus
   * the addresses on the provider's suppression list where it is read. A stock, not a flow.
   */
  suppressed: number;
  /**
   * Of `suppressed`, the people opted out because an address of theirs bounced (the provider's
   * report, where the project takes them). Their addresses are on the provider's list too, so
   * reading it does not count them again. Someone opted out by a complaint is not told apart
   * here: the engine records it as an unsubscribe, so that rare person may count twice.
   */
  suppressedBounced?: number;
}

/** Where a report's bounces and complaints came from, and why they may be missing. */
export interface DeliverabilityFeedback {
  provider: 'resend' | 'cloudflare' | 'ses';
  /**
   * `ok`: read. `forbidden`: the key works for sending but may not read the suppression list.
   * `failed`: the provider did not answer (the message says how).
   */
  status: 'ok' | 'forbidden' | 'failed';
  message?: string;
  /** The suppression list was longer than the studio reads; the oldest entries are left out. */
  truncated?: boolean;
}

/** The range as a whole and day by day, every day present, oldest first. */
export interface DeliverabilityReport {
  totals: DeliverabilityTotals;
  days: (DeliverabilityTotals & { /** ISO `YYYY-MM-DD`. */ date: string })[];
  /** Set where the studio read a provider for the bounces and complaints. */
  feedback?: DeliverabilityFeedback;
  /**
   * A fast-forwarded environment's clock (`now - (anchor - t) × scale`, in epoch ms), so the
   * provider's real timestamps land on the same journey days as the report's own counts.
   */
  journeyClock?: { now: number; anchor: number; scale: number };
  /** The IANA zone the days were cut in, so the provider's timestamps are cut the same way. */
  timeZone?: string;
}

/**
 * One of a sending domain's DNS checks. `unknown` is a check that could not decide (no DKIM key
 * under any selector tried), which is not a failure.
 */
export interface DomainCheck {
  status: 'pass' | 'warn' | 'fail' | 'unknown';
  /** Why it is not a pass. */
  reason?:
    | 'missing'
    | 'multiple'
    | 'allowsAnyone'
    | 'neutral'
    | 'monitorOnly'
    | 'invalid'
    | 'noSelector';
  /** The record found, as published. */
  record?: string;
  /** DKIM: the selector whose key was found. */
  selector?: string;
}

/** How a domain the email templates send from is set up in DNS (the dev server looks it up). */
export interface DomainAuth {
  domain: string;
  spf: DomainCheck;
  dkim: DomainCheck;
  dmarc: DomainCheck;
  /** ISO time of the lookup. */
  checkedAt: string;
}

/** A segment over a range, or on one day of it. Everything is about its current members. */
export interface SegmentTotals {
  /** Its size at the end of the day or range; null before the first one was recorded. */
  size: number | null;
  /** Current members by the day they joined. Those who have left since are not known. */
  joined: number;
  /** Messages delivered to the members, and how many of those were opened and clicked. */
  delivered: number;
  opened: number;
  clicked: number;
}

/** One segment in numbers: where it stands now, and the range as a whole and day by day. */
export interface SegmentStats {
  now: {
    size: number;
    /** Everyone the engine knows, the size's denominator. */
    everyone: number;
    /** Members in a workflow right now. */
    active: number;
    /** Members with an address or a device they have not switched off entirely. */
    reachable: number;
    /** Members who opted out of anything, a single topic included. */
    optedOut: number;
  };
  totals: SegmentTotals;
  /** Every day of the range, oldest first. */
  days: (SegmentTotals & { /** ISO `YYYY-MM-DD`. */ date: string })[];
}

/* -------------------------------- Messages -------------------------------- */

/**
 * Where a copy got to, its furthest step: `clicked` (a person clicked a link), `human_opened` (a
 * person opened it), `machine_opened` (only a machine touched it: Apple's privacy proxy fetching
 * the pixel on delivery, a security scanner following links), `delivered` (the transport took it),
 * `sent` (the transport has not answered yet, or was never asked to say), `undelivered` (it settled
 * without delivering: a bounce, a dead token) or `skipped` (the step reached the person and sent
 * nothing: no device, opted out). Who opened or clicked is the engine's verdict when it recorded
 * the open (`message_open.machine`).
 */
export type MessageLogStatus =
  | 'clicked'
  | 'human_opened'
  | 'machine_opened'
  | 'delivered'
  | 'sent'
  | 'undelivered'
  | 'skipped';

export const MESSAGE_LOG_STATUSES = [
  'clicked',
  'human_opened',
  'machine_opened',
  'delivered',
  'sent',
  'undelivered',
  'skipped',
] as const satisfies readonly MessageLogStatus[];

/** The channels the Messages page tells apart: a push is one, whatever device it went to. */
export type MessageLogChannel = 'email' | 'push';

/** A Messages page query: a page, optionally narrowed by text, channel and status. */
export interface MessageLogQuery {
  limit: number;
  offset: number;
  /**
   * Matches the recipient (an address or a device), the person's user id, the template, and the
   * subject or title of a copy whose content is kept.
   */
  search?: string;
  channel?: MessageLogChannel;
  status?: MessageLogStatus;
}

/** One copy as the Messages page lists it. */
export interface MessageLogEntry {
  /** The copy's id (`message.id`, a UUID v7). */
  id: string;
  /** ISO time it was sent. */
  at: string;
  workflow: string;
  /** The workflow's display name. */
  workflowName: string;
  template: string;
  /** Where it landed: `email`, `push_ios`, `push_android`, `push_web`, or `push` for a skip. */
  channel: string;
  nodeId: string;
  /** The person's user id; a visitor nobody signed in as is shown by their subject id. */
  person: string;
  /** Their name, when the profile has one. */
  personName: string | null;
  /** Where it went (an email address, a device), when its content is kept. */
  recipient: string | null;
  /** The email's subject or the push's title, when its content is kept. */
  title: string | null;
  status: MessageLogStatus;
  /** Why it was not delivered, or skipped. */
  reason: string | null;
  /** First open and click a person made (a machine's are left out); null when none. */
  openedAt: string | null;
  clickedAt: string | null;
  /** Whether what it said is kept (`message_content`): not for a sensitive template, nor once retention ran out. */
  hasContent: boolean;
}

/** One page of copies, plus how many match the query. */
export interface MessageLogPage {
  messages: MessageLogEntry[];
  total: number;
}

/** What one copy said, as the engine kept it (`message_content`). */
export type MessageContentView =
  | {
      channel: 'email';
      from: string;
      replyTo?: string;
      subject: string;
      /** As rendered, before tracking: no pixel, no tracked links. */
      html: string;
    }
  | { channel: 'push'; title: string; body: string; image?: string; url?: string };

/** One copy on its own page: the list's row, what became of it, and what it said. */
export interface MessageDetail extends MessageLogEntry {
  deliveredAt: string | null;
  /** The provider's id for it (SES MessageId, APNs apns-id, FCM message name). */
  providerMessageId: string | null;
  /** The email's or push's subscription topic; null for a transactional one. */
  topic: string | null;
  unsubscribedAt: string | null;
  content: MessageContentView | null;
}

/**
 * The words of a Messages search, each of which a copy must match somewhere: split on spaces,
 * repeats dropped, at most eight (a pasted paragraph is not a search).
 */
export function searchWords(search: string | undefined): string[] {
  return [
    ...new Set(
      (search ?? '')
        .trim()
        .split(/\s+/)
        .filter((word) => word !== '')
    ),
  ].slice(0, 8);
}

/** The Messages page's status filter as it arrives (JSON over HTTP): one of the statuses, or none. */
export function parseMessageLogStatus(value: unknown): MessageLogStatus | undefined {
  if (value === undefined || value === null || value === 'all') return undefined;
  if ((MESSAGE_LOG_STATUSES as readonly unknown[]).includes(value)) {
    return value as MessageLogStatus;
  }
  throw new Error(
    `status must be one of ${MESSAGE_LOG_STATUSES.join(', ')} or 'all', not ${JSON.stringify(value)}`
  );
}

/** The Messages page's channel filter as it arrives: `email`, `push`, or none. */
export function parseMessageLogChannel(value: unknown): MessageLogChannel | undefined {
  if (value === undefined || value === null || value === 'all') return undefined;
  if (value === 'email' || value === 'push') return value;
  throw new Error(`channel must be email, push or 'all', not ${JSON.stringify(value)}`);
}

/** What a list page searches: each has its definitions in the database once deployed. */
export type SearchKind = 'workflows' | 'segments' | 'templates';

/** A search over deployed definitions. */
export interface SearchAnswer {
  /** Ids whose text contains what was typed. */
  matched: string[];
  /** The texts searched, per id; the Studio matches any other text it shows itself. */
  searched: Record<string, string[]>;
}

/**
 * Where runtime numbers come from. Without one the studio shows what the code
 * defines and says the numbers are not configured: it never makes any up.
 */
export interface StatsSource {
  /** Totals per workflow. */
  reports?: () => Promise<WorkflowReport[]> | WorkflowReport[];
  /** Event volume, latency and failures across the project (Home's Performance cards). */
  performance?: (
    range: Pick<StatsRange, 'from' | 'to'>
  ) => Promise<PerformanceReport> | PerformanceReport;
  /** Bounces, complaints, unsubscribes and the suppression list (Home's Deliverability cards). */
  deliverability?: (
    range: Pick<StatsRange, 'from' | 'to'>
  ) => Promise<DeliverabilityReport> | DeliverabilityReport;
  /** Size per segment. */
  segments?: () => Promise<SegmentReport[]> | SegmentReport[];
  /** One segment's numbers (its page): who can be reached, who is joining, how they respond. */
  segment?: (
    id: string,
    range: Pick<StatsRange, 'from' | 'to'>
  ) => Promise<SegmentStats> | SegmentStats;
  /** Search over the deployed definitions (the Workflows, Segments and Templates pages). */
  search?: (kind: SearchKind, text: string) => Promise<SearchAnswer> | SearchAnswer;
  /** Everyone the engine knows, a page at a time (the People page). */
  people?: (query: PeopleQuery) => Promise<PeoplePage> | PeoplePage;
  /** One person by user id (a person's page); null when there is no such person. */
  person?: (id: string) => Promise<Person | null> | Person | null;
  /** What happened to one person, newest first (a person's page). */
  timeline?: (id: string) => Promise<TimelineItem[]> | TimelineItem[];
  /** Every copy sent, newest first, a page at a time (the Messages page). */
  messageLog?: (query: MessageLogQuery) => Promise<MessageLogPage> | MessageLogPage;
  /** One copy and what it said, by id (a message's page); null when there is no such copy. */
  message?: (id: string) => Promise<MessageDetail | null> | MessageDetail | null;
  /** Who is in one segment right now, a page at a time. */
  profiles?: (segmentName: string, query: ProfileQuery) => Promise<ProfilePage> | ProfilePage;
  /**
   * How many people a launch of broadcast `id` would reach now, counted as the host's preview
   * counts them (its page's Audience card, and the `--confirm` its launch command carries).
   */
  broadcastAudience?: (id: string) => Promise<BroadcastAudience> | BroadcastAudience;
  /** One broadcast's launches, latest first (its page's Launches card). */
  broadcastRuns?: (id: string) => Promise<BroadcastRunReport[]> | BroadcastRunReport[];
  /** Users waiting on each node of one workflow (drives the canvas badges). */
  nodeStats?: (workflowName: string) => Promise<NodeStats> | NodeStats;
  /** Time series behind the Overview's chart cards, bucketed as asked. */
  metrics?: (workflowName: string, query: MetricsQuery) => Promise<MetricPoint[]> | MetricPoint[];
  /** Most-clicked destinations across the whole workflow, any order. */
  links?: (workflowName: string, query: StatsRange) => Promise<LinkStat[]> | LinkStat[];
  /** Per-send funnel, one row per message node. */
  messages?: (workflowName: string, query: StatsRange) => Promise<MessageStat[]> | MessageStat[];
  /**
   * Whoever has exactly this email or user id, with their push devices (a push template's test
   * send). Only the dev server calls it: the page is given a device's last characters, not its
   * token.
   */
  devices?: (emailOrId: string) => Promise<DeviceOwner[]> | DeviceOwner[];
}

/**
 * Identity helper for `workflow.stats.ts` — the studio's optional runtime
 * data source, kept apart from the project: the project describes what is
 * deployed, this is how the studio reads numbers about it. It runs on the
 * studio's dev server (Node), so it can query the project's database or API
 * with credentials from the environment; the page calls it over HTTP, and
 * every answer must be JSON.
 */
export function defineStats(stats: StatsSource): StatsSource {
  return stats;
}

/** Why the studio has nothing to show: the project failed to load, or to compile. */
export interface StudioError {
  /** `compile`: compileConfig refused it (the message names the workflow and node). */
  kind: 'load' | 'compile';
  message: string;
}

/**
 * What the app actually receives from the virtual config module. Everything
 * here is either compiled output (workflow and segment IR, from the same
 * `compileConfig` the Worker deploys) or preview-safe template data — the
 * project object itself never reaches the browser.
 */
export interface ResolvedStudioConfig {
  title?: string;
  /** Compiled workflows, keyed by workflow name (empty when `error` is set). */
  workflows: Record<string, WorkflowIR>;
  /** The project's email templates by id (empty if none). */
  emails: Record<string, EmailTemplate>;
  /** The project's push templates by id (empty if none). */
  pushes: Record<string, PushTemplate>;
  /** The project's Discord webhook templates by id (empty if none). */
  discords: Record<string, DiscordTemplate>;
  /** The project's Slack webhook templates by id (empty if none). */
  slacks: Record<string, SlackTemplate>;
  /** Compiled named segments. */
  segments: SegmentIR[];
  /** The config's `email`: the default unsubscribe link, and how opens and clicks are judged. */
  email: EmailConfig;
  /** Set when the project failed to load or compile; the shell shows it instead of the views. */
  error?: StudioError;
  stats?: StatsSource;
}

/* What the Studio's numbers look like: workflow reports, metrics over time, performance and deliverability. */

/** Node id → how many users currently sit on that node. */
export type NodeStats = Record<string, number>;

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

/** Per-workflow totals for the list and metrics views. */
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

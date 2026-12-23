/* People and segments as the stats source reports them. */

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

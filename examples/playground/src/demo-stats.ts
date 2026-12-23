import {
  type BroadcastAudience,
  type BroadcastRunReport,
  type DeliverabilityReport,
  type DeliverabilityTotals,
  type DeviceOwner,
  type Granularity,
  type LinkStat,
  type MessageStat,
  type MetricChannel,
  type MetricPoint,
  type MetricsQuery,
  type PeoplePage,
  type PeopleQuery,
  type PerformanceReport,
  type PerformanceTotals,
  type Person,
  type Profile,
  type ProfilePage,
  type SegmentReport,
  type SegmentStats,
  type StatsRange,
  type StatsSource,
  type TimelineItem,
  type WorkflowReport,
  emailSubscriptionStatus,
  parseEmailStatusFilter,
} from '@sendwend/studio/config';
import type { NodeIR, SegmentRef, WorkflowBuilder, WorkflowIR } from 'sendwend';
import { newYearSale, productUpdate } from './broadcasts';
import { demoMessageId, demoMessages } from './demo-messages';
import {
  activationNudge,
  checkoutRecovery,
  christmasPromo,
  onboarding,
  onboardingEdu,
  reengagement,
  winback,
} from './workflows';
import * as reengagementModule from './workflows/reengagement';
import * as segmentModule from './workflows/segments';

/**
 * Stand-in for a real engine: deterministic numbers derived from the workflow
 * name, so the reports and badges have something to render. A real project
 * points workflow.stats.ts at its stats API (Analytics Engine, D1, …) —
 * and needs none of this file.
 */

const WORKFLOWS: WorkflowBuilder[] = [
  checkoutRecovery,
  onboardingEdu,
  winback,
  reengagement,
  onboarding,
  christmasPromo,
  activationNudge,
  newYearSale,
  productUpdate,
];

const pseudoRandom = (seed: string, max: number) => {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return hash % max;
};

/* ---------------------------------- Dates ---------------------------------- */

const DAY_MS = 86_400_000;

/** Local calendar day, not a UTC instant — see the note on the studio's isoDay. */
const isoDay = (date: Date) =>
  `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`;

const parseDay = (iso: string) => {
  const [year = 1970, month = 1, day = 1] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
};

/** Every day in an inclusive range, oldest first. Capped: a decade of buckets helps nobody. */
const daysIn = ({ from, to }: StatsRange): string[] => {
  const start = parseDay(from);
  const end = parseDay(to);
  const count = Math.min(
    732,
    Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1)
  );
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(start);
    date.setDate(date.getDate() + index);
    return isoDay(date);
  });
};

/** Days since the epoch — a stable phase for the seasonal wobble, independent of the range. */
const dayIndex = (iso: string) => Math.round(parseDay(iso).getTime() / DAY_MS);

/** The bucket an ISO day falls into: itself, its Monday, or the first of its month. */
const bucketOf = (iso: string, granularity: Granularity): string => {
  if (granularity === 'day') return iso;
  const date = parseDay(iso);
  if (granularity === 'month') return `${iso.slice(0, 7)}-01`;
  /* getDay() is Sunday-first; shift so a week starts on Monday. */
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return isoDay(date);
};

/* --------------------------------- Channels -------------------------------- */

/**
 * Every channel carries traffic in the demo, weighted so email dominates the
 * way it does in a real project. A live stats API would only report channels
 * the workflow actually sends on; here an empty chart on every dropdown entry
 * but one would just look broken.
 */
const CHANNEL_WEIGHT: Record<MetricChannel, number> = {
  email: 1,
  push_ios: 0.42,
  push_android: 0.36,
  push_web: 0.14,
  slack: 0.11,
  discord: 0.07,
  sms: 0.18,
  webhook: 0.05,
};

const CHANNELS = Object.keys(CHANNEL_WEIGHT) as MetricChannel[];

/**
 * Which analytics channel a message node reports under.
 *
 * The DSL's `push` is one node reaching two app stores; the demo pins each node
 * to one platform so a row has a stable channel. `in_app` and `survey` return
 * nothing on purpose: an in-product surface has no transport receipt, no open
 * pixel and no unsubscribe, so it has no row in a delivery funnel.
 */
function analyticsChannel(node: Extract<NodeIR, { type: 'message' }>): MetricChannel | undefined {
  switch (node.channel) {
    case 'email':
      return 'email';
    case 'sms':
      return 'sms';
    case 'slack':
      return 'slack';
    case 'discord':
      return 'discord';
    case 'push':
      return pseudoRandom(`${node.id}:platform`, 2) === 0 ? 'push_ios' : 'push_android';
    default:
      return undefined;
  }
}

/* -------------------------------- Time series ------------------------------- */

const EMPTY_POINT = (date: string): MetricPoint => ({
  date,
  sent: 0,
  delivered: 0,
  opened: 0,
  clicked: 0,
  entered: 0,
  converted: 0,
});

/** One channel's funnel for one day: a wobble on a slow seasonal trend. */
function dailyPoint(name: string, channel: MetricChannel, date: string): MetricPoint {
  const seed = `${name}:${channel}:${date}`;
  const wobble = 0.75 + pseudoRandom(`${seed}:w`, 50) / 100;
  const trend = 1 + Math.sin((dayIndex(date) / 30) * Math.PI * 2) * 0.15;
  const sent = Math.round(900 * CHANNEL_WEIGHT[channel] * wobble * trend);
  const delivered = Math.round(sent * (0.94 + pseudoRandom(`${seed}:d`, 6) / 100));
  const opened = Math.round(delivered * (0.22 + pseudoRandom(`${seed}:o`, 18) / 100));
  const clicked = Math.round(opened * (0.18 + pseudoRandom(`${seed}:c`, 14) / 100));
  // A user gets a few sends: entries run well under sends, and conversions are a share of them
  const entered = Math.round(sent * (0.35 + pseudoRandom(`${seed}:e`, 10) / 100));
  const converted = Math.round(entered * (0.06 + pseudoRandom(`${seed}:v`, 10) / 100));

  /*
   * Only email has a tracking pixel to prefetch and links to rewrite, so only
   * email comes back split. Apple's Mail Privacy Protection fetches the pixel
   * for everything it relays and Gmail's proxy caches it — roughly half of
   * reported opens are nobody, and the share moves with the audience's client
   * mix. Scanners following links are a far smaller slice of clicks. Every
   * other transport reports nothing to split, and the studio then draws one
   * line, which is the whole mechanism behind "Email splits, All channels does
   * not".
   */
  const openedMachine =
    channel === 'email'
      ? Math.round(opened * (0.42 + pseudoRandom(`${seed}:mo`, 24) / 100))
      : undefined;
  const clickedMachine =
    channel === 'email'
      ? Math.round(clicked * (0.08 + pseudoRandom(`${seed}:mc`, 15) / 100))
      : undefined;

  return {
    date,
    sent,
    delivered,
    opened,
    /* Subtracted, never generated: the halves have to add back up to the
       total, because the card plots all three against one denominator. */
    openedHuman: openedMachine === undefined ? undefined : opened - openedMachine,
    openedMachine,
    clicked,
    clickedHuman: clickedMachine === undefined ? undefined : clicked - clickedMachine,
    clickedMachine,
    entered,
    converted,
  };
}

/**
 * Sum one optional half. Absent means "this transport cannot tell the two
 * apart", which adds nothing — so a range of email days accumulates into a
 * split bucket, and a range of SMS days stays unsplit.
 */
const addPart = (total: number | undefined, part: number | undefined): number | undefined =>
  total === undefined && part === undefined ? undefined : (total ?? 0) + (part ?? 0);

const addPoint = (total: MetricPoint, point: MetricPoint): MetricPoint => ({
  date: total.date,
  sent: total.sent + point.sent,
  delivered: total.delivered + point.delivered,
  opened: total.opened + point.opened,
  openedHuman: addPart(total.openedHuman, point.openedHuman),
  openedMachine: addPart(total.openedMachine, point.openedMachine),
  clicked: total.clicked + point.clicked,
  clickedHuman: addPart(total.clickedHuman, point.clickedHuman),
  clickedMachine: addPart(total.clickedMachine, point.clickedMachine),
  entered: total.entered + point.entered,
  converted: total.converted + point.converted,
});

/** A day across the selected channels — one of them, or all of them summed. */
const dayTotal = (name: string, date: string, channel: MetricChannel | undefined): MetricPoint => {
  if (channel !== undefined) return dailyPoint(name, channel, date);
  const total = CHANNELS.reduce(
    (running, one) => addPoint(running, dailyPoint(name, one, date)),
    EMPTY_POINT(date)
  );
  /* Summed across channels the split is a lie by omission: email's two halves
     would sit under an `opened` that also counts six transports nobody can
     attribute, so they would not add up. Drop it and the card falls back to
     the single line All channels is supposed to show. */
  return {
    ...total,
    openedHuman: undefined,
    openedMachine: undefined,
    clickedHuman: undefined,
    clickedMachine: undefined,
  };
};

function metricsFor(name: string, query: MetricsQuery): MetricPoint[] {
  const buckets = new Map<string, MetricPoint>();
  for (const date of daysIn(query)) {
    const key = bucketOf(date, query.granularity);
    const running = buckets.get(key) ?? EMPTY_POINT(key);
    buckets.set(key, addPoint(running, dayTotal(name, date, query.channel)));
  }
  return Array.from(buckets.values());
}

/* ----------------------------------- Links ---------------------------------- */

/*
 * Destinations a marketing flow would actually link to, so the table reads
 * real. Acme is the placeholder the rest of the demo already uses (see the
 * sender addresses in workflow.config.ts) — fixtures should never carry a name
 * that belongs to somebody.
 */
const LINK_POOL = [
  'https://acme.io/',
  'https://acme.io/dashboard',
  'https://acme.io/pricing',
  'https://acme.io/templates',
  'https://acme.io/changelog',
  'https://acme.io/help/getting-started',
  'https://instagram.com/acme',
  'https://youtube.com/@acme',
  'https://twitter.com/acme',
  'https://linkedin.com/company/acme',
  'https://wa.me/15550100',
];

function linksFor(name: string, query: StatsRange): LinkStat[] {
  const days = daysIn(query).length;
  /* A single channel carries a slice of the traffic, so it clicks a slice too. */
  const share = query.channel === undefined ? 1 : CHANNEL_WEIGHT[query.channel] / 3;
  return LINK_POOL.map((url) => ({
    url,
    clicks: Math.round(days * share * (0.2 + pseudoRandom(`${name}:${url}`, 400) / 100)),
  })).sort((a, b) => b.clicks - a.clicks);
}

/* ------------------------------- Message stats ------------------------------- */

/** Walk the IR depth-first; branch arms, cohort arms and timeout lanes included. */
function walk(nodes: readonly NodeIR[], visit: (node: NodeIR) => void): void {
  for (const node of nodes) {
    visit(node);
    switch (node.type) {
      case 'branch':
        for (const branchCase of node.cases) walk(branchCase.flow, visit);
        if (node.otherwise) walk(node.otherwise, visit);
        break;
      case 'cohort':
        for (const arm of node.arms) walk(arm.flow, visit);
        break;
      case 'wait_until':
        if (Array.isArray(node.onTimeout)) walk(node.onTimeout, visit);
        break;
      default:
        break;
    }
  }
}

function messagesFor(ir: WorkflowIR, query: StatsRange): MessageStat[] {
  const days = daysIn(query).length;
  const rows: MessageStat[] = [];

  walk(ir.flow, (node) => {
    if (node.type !== 'message') return;
    const channel = analyticsChannel(node);
    if (channel === undefined) return;
    if (query.channel !== undefined && query.channel !== channel) return;

    const seed = `${ir.id}:${node.id}`;
    /* Sends taper down the flow: later nodes only see whoever is still in it. */
    const perDay = 4 + pseudoRandom(`${seed}:volume`, 44);
    const sent = Math.round(days * perDay * CHANNEL_WEIGHT[channel]);
    const delivered = Math.round(sent * (0.94 + pseudoRandom(`${seed}:d`, 6) / 100));
    const opened = Math.round(delivered * (0.2 + pseudoRandom(`${seed}:o`, 20) / 100));
    const clicked = Math.round(opened * (0.04 + pseudoRandom(`${seed}:c`, 12) / 100));
    const unsubscribed = Math.round(delivered * (pseudoRandom(`${seed}:u`, 20) / 1000));

    /* Some people a step reaches get nothing: a push skips the many with no device, any step
       those who opted out (never a transactional one, nor a post to a team channel) */
    const isPush = channel.startsWith('push');
    const noDevice = isPush ? Math.round(sent * (0.6 + pseudoRandom(`${seed}:nd`, 160) / 100)) : 0;
    const optedOut =
      node.topic === null || !(isPush || channel === 'email')
        ? 0
        : Math.round(sent * (0.01 + pseudoRandom(`${seed}:oo`, 3) / 100));
    rows.push({
      ...(noDevice + optedOut > 0
        ? { skipped: { noDevice, optedOut, reached: sent + noDevice + optedOut } }
        : {}),
      nodeId: node.id,
      template: node.template,
      channel,
      sent,
      delivered,
      opened,
      clicked,
      unsubscribed,
    });
  });

  return rows;
}

/* --------------------------------- Reports ---------------------------------- */

/** 30 days ending today — what the list's sparklines and totals summarise. */
const RECENT: MetricsQuery = (() => {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 29);
  return { from: isoDay(from), to: isoDay(to), granularity: 'day' };
})();

const reportFor = (name: string): WorkflowReport => {
  const points = metricsFor(name, RECENT);
  const sum = (key: 'delivered' | 'opened' | 'clicked' | 'converted') =>
    points.reduce((total, point) => total + point[key], 0);

  /* At least as many entered as the sends delivered need: each journey sends each step once. */
  let steps = 0;
  const ir = irOf(name);
  if (ir !== undefined) {
    walk(ir.flow, (node) => {
      if (node.type === 'message') steps += 1;
    });
  }
  const entered = Math.max(
    2_000 + pseudoRandom(name, 8_000),
    Math.ceil(sum('delivered') / Math.max(1, steps) / 0.9)
  );
  const active = pseudoRandom(`${name}:active`, Math.floor(entered / 4));
  /* A few workflows carry failed runs, so the list's failure badge has something to show. */
  const failed =
    pseudoRandom(`${name}:failed`, 3) === 0 ? 1 + pseudoRandom(`${name}:failures`, 20) : 0;
  /* Entries spread over the window in the shape of the sends they caused. */
  const sent = Math.max(1, sum('delivered'));

  return {
    id: name,
    entered,
    active,
    failed,
    completed: entered - active,
    delivered: sum('delivered'),
    opened: sum('opened'),
    clicked: sum('clicked'),
    converted: sum('converted'),
    /* The list draws sparklines from these; one point per day is plenty. */
    series: {
      entered: points.map((point) => Math.round((point.delivered / sent) * entered)),
      delivered: points.map((point) => point.delivered),
      opened: points.map((point) => point.opened),
      clicked: points.map((point) => point.clicked),
      converted: points.map((point) => point.converted),
    },
  };
};

/**
 * Segment sizes drift rather than wobble: membership is a population, so it
 * trends instead of jumping day to day the way a send count does.
 */
const segmentDates = daysIn(RECENT);

const segmentReportFor = (name: string): SegmentReport => {
  /* As many as the demo's people say they are, so a segment's size and its members agree. */
  const size = PEOPLE.filter((person) => isIn(person, name)).length;
  const drift = (pseudoRandom(`${name}:drift`, 60) - 25) / 100;
  const series = segmentDates.map((date, index) => {
    if (index === segmentDates.length - 1) return size;
    const progress = index / (segmentDates.length - 1);
    const noise = 0.98 + pseudoRandom(`${name}:${date}`, 5) / 100;
    return Math.round(size * (1 - drift * (1 - progress)) * noise);
  });
  return { id: name, size, series };
};

/** One segment's page: the members the demo's people make up, and what they were sent. */
const segmentFor = (name: string, range: Pick<StatsRange, 'from' | 'to'>): SegmentStats => {
  const members = PEOPLE.filter((person) => isIn(person, name));
  const size = members.length;
  const today = isoDay(new Date());
  const growth = (5 + pseudoRandom(`${name}:growth`, 30)) / 10_000;
  const days = daysIn(range).map((date) => {
    const ago = dayIndex(today) - dayIndex(date);
    const seed = `${name}:${date}`;
    const delivered = Math.round(size * (0.12 + pseudoRandom(`${seed}:d`, 14) / 100));
    const opened = Math.round(delivered * (0.3 + pseudoRandom(`${seed}:o`, 25) / 100));
    return {
      date,
      size: Math.max(
        0,
        Math.round(size * (1 - growth * ago)) - (ago === 0 ? 0 : pseudoRandom(seed, 3))
      ),
      joined: pseudoRandom(`${seed}:j`, 1 + Math.ceil(size / 30)),
      delivered,
      opened,
      clicked: Math.round(opened * (0.1 + pseudoRandom(`${seed}:c`, 15) / 100)),
    };
  });
  const sum = (key: 'joined' | 'delivered' | 'opened' | 'clicked') =>
    days.reduce((total, day) => total + day[key], 0);
  return {
    now: {
      size,
      everyone: PEOPLE.length,
      active: members.filter((person) => (person.journeys?.active ?? 0) > 0).length,
      reachable: members.filter((person) => person.email !== undefined).length,
      optedOut: members.filter((person) => (person.optedOut ?? []).length > 0).length,
    },
    totals: {
      size: days.at(-1)?.size ?? size,
      joined: sum('joined'),
      delivered: sum('delivered'),
      opened: sum('opened'),
      clicked: sum('clicked'),
    },
    days,
  };
};

/** A segment is named but has no builder's toIR. */
const isSegment = (value: unknown): value is SegmentRef =>
  typeof value === 'object' && value !== null && '__segment' in value;

/*
 * Every segment the demo declares, from the modules that declare them. A real
 * stats API would
 * return whatever it tracks and the UI would match by name, so this list only
 * has to cover the demo. flatMap, not filter+map: the guard narrows inline,
 * where filter's overload cannot against this union.
 */
const SEGMENT_NAMES = [segmentModule, reengagementModule].flatMap((module) =>
  Object.values(module).flatMap((value) => (isSegment(value) ? [value.id] : []))
);

/* A stable cast of fake people, so paging through them is not a slideshow. */
const FIRST = ['ava', 'noah', 'mia', 'liam', 'zoe', 'kai', 'iris', 'omar', 'lena', 'raj'];
const LAST = ['chen', 'silva', 'novak', 'okafor', 'muller', 'tanaka', 'diaz', 'ahmed'];
const PLANS = ['free', 'pro', 'business'];

const profileFor = (segmentName: string, index: number): Profile => {
  const seed = `${segmentName}:${index}`;
  const first = FIRST[pseudoRandom(`${seed}:f`, FIRST.length)] ?? 'ava';
  const last = LAST[pseudoRandom(`${seed}:l`, LAST.length)] ?? 'chen';
  const created = new Date();
  created.setDate(created.getDate() - pseudoRandom(`${seed}:age`, 720));

  return {
    id: `usr_${pseudoRandom(seed, 0xffffff).toString(16).padStart(6, '0')}`,
    email: `${first}.${last}${index}@example.com`,
    createdAt: created.toISOString(),
    properties: {
      first_name: first,
      last_name: last,
      // Deterministic placeholder portrait; the drawer falls back to initials without one
      picture: `https://i.pravatar.cc/80?u=${seed}`,
      subscription_plan: PLANS[pseudoRandom(`${seed}:plan`, PLANS.length)] ?? 'free',
      subscription_status: pseudoRandom(`${seed}:status`, 10) > 2 ? 'active' : 'cancelled',
      auto_renew_enabled: pseudoRandom(`${seed}:renew`, 10) > 3,
      docs_created: pseudoRandom(`${seed}:docs`, 240),
      last_seen_at: new Date(Date.now() - pseudoRandom(`${seed}:seen`, 30) * DAY_MS)
        .toISOString()
        .slice(0, 10),
      country: ['US', 'DE', 'JP', 'BR', 'NG'][pseudoRandom(`${seed}:cc`, 5)] ?? 'US',
      utm_source:
        ['google', 'newsletter', 'product_hunt', 'twitter', 'referral', 'direct'][
          pseudoRandom(`${seed}:utm`, 6)
        ] ?? 'direct',
      marketing_opt_in: pseudoRandom(`${seed}:opt`, 10) > 4,
    },
  };
};

/* -------------------------------- People --------------------------------- */

/** How many people the demo engine knows. */
const PEOPLE_TOTAL = 328;
const PERSON_FIRST = [
  'Finn',
  'Lucas',
  'Felix',
  'Lena',
  'Ingrid',
  'Jonas',
  'Mateo',
  'Noah',
  'Sam',
  'Olivia',
  'Wen',
  'Aiko',
  'Priya',
  'Omar',
];
const PERSON_LAST = [
  'Larsen',
  'Schmidt',
  'Rossi',
  'Ortiz',
  'Novak',
  'Moreau',
  'Fischer',
  'Costa',
  'Martin',
  'Silva',
  'Khan',
  'Tanaka',
];
const DOMAINS = ['fastmail.com', 'gmail.com', 'icloud.com', 'proton.me', 'outlook.com', 'acme.io'];

/**
 * The demo's people, most recently seen first: a profile each, journeys and messages drawn from
 * the seed, and segment memberships so the People page's filter has something to narrow.
 */
const isIn = (person: Person, segment: string) =>
  person.segments?.some(({ id }) => id === segment) === true;

const PEOPLE: Person[] = Array.from({ length: PEOPLE_TOTAL }, (_, i) => {
  const seed = `person:${i}`;
  const first = PERSON_FIRST[pseudoRandom(`${seed}:f`, PERSON_FIRST.length)] ?? 'Finn';
  const last = PERSON_LAST[pseudoRandom(`${seed}:l`, PERSON_LAST.length)] ?? 'Larsen';
  const domain = DOMAINS[pseudoRandom(`${seed}:d`, DOMAINS.length)] ?? 'gmail.com';
  const { email: _profileEmail, ...base } = profileFor('people', i);
  const total = 1 + pseudoRandom(`${seed}:jt`, 4);
  const sent = pseudoRandom(`${seed}:sent`, 11);
  const opened = Math.min(sent, pseudoRandom(`${seed}:open`, 7));
  const unreachable = sent > 0 && pseudoRandom(`${seed}:bounce`, 40) === 0;
  /*
   * Email status, from Sendwend's opt-outs alone: a fifth opted out of all email, a few with no
   * email address (unknown: nowhere to send), and the rest subscribed.
   */
  const draw = pseudoRandom(`${seed}:email`, 20);
  const optedOutOfEmail = draw < 4;
  const topicOptOut = pseudoRandom(`${seed}:opt`, 9) === 0 ? ['marketing'] : [];
  const email =
    i !== 0 && draw >= 18
      ? undefined
      : `${first}.${last}${i === 0 ? '' : i}@${domain}`.toLowerCase();
  return {
    ...base,
    ...(email === undefined ? {} : { email }),
    properties: {
      ...base.properties,
      name: `${first} ${last}`,
      first_name: first.toLowerCase(),
      last_name: last.toLowerCase(),
      /* Half the cast has a portrait, so the list shows both pictures and initials. */
      picture: i % 2 === 0 ? base.properties?.picture : undefined,
    },
    /* Spread over the last few days, newest first. */
    lastSeenAt: new Date(Date.now() - (30 + i * 17) * 60_000).toISOString(),
    journeys: { active: Math.min(total, i < 260 ? 1 + pseudoRandom(`${seed}:ja`, 3) : 0), total },
    messages: {
      sent,
      opened: unreachable ? 0 : opened,
      clicked: unreachable ? 0 : Math.min(opened, pseudoRandom(`${seed}:click`, 3)),
      undelivered: unreachable ? sent : 0,
    },
    optedOut: optedOutOfEmail ? ['email', ...topicOptOut] : topicOptOut,
    emailSubscription: {
      status: emailSubscriptionStatus({ optedOut: optedOutOfEmail, email }),
      ...(optedOutOfEmail
        ? {
            since: new Date(
              Date.now() - (40 + pseudoRandom(`${seed}:since`, 400)) * DAY_MS
            ).toISOString(),
          }
        : {}),
    },
    segments: SEGMENT_NAMES.filter((name) => pseudoRandom(`${seed}:${name}`, 3) === 0)
      .map((name) => ({
        id: name,
        since: new Date(
          Date.now() - (30 + i * 17) * 60_000 - pseudoRandom(`${seed}:${name}:since`, 60) * DAY_MS
        ).toISOString(),
      }))
      .sort((a, b) => b.since.localeCompare(a.since)),
  };
});

const peopleFor = ({ limit, offset, search, segment, emailStatus }: PeopleQuery): PeoplePage => {
  const needle = search?.trim().toLowerCase() ?? '';
  const status = parseEmailStatusFilter(emailStatus);
  const matches = PEOPLE.filter(
    (person) =>
      (segment === undefined || isIn(person, segment)) &&
      (status === undefined || person.emailSubscription?.status === status) &&
      (needle === '' ||
        [
          person.id,
          person.email ?? '',
          typeof person.properties?.name === 'string' ? person.properties.name : '',
        ].some((text) => text.toLowerCase().includes(needle)))
  );
  return {
    total: matches.length,
    people: matches.slice(offset, offset + limit),
  };
};

/** A user agent per device the demo's opens come from. */
const AGENTS = [
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15',
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36',
];

/**
 * A person's history, newest first: for each workflow they entered, the event that started it,
 * the entry, its messages (some opened, a few clicked) and, for the finished ones, the exit.
 * Deterministic per person, and in line with their row on the People page.
 */
const timelineFor = (id: string): TimelineItem[] => {
  const person = PEOPLE.find((candidate) => candidate.id === id);
  if (person === undefined) return [];
  const irs = WORKFLOWS.map((builder) => builder.toIR());
  const total = person.journeys?.total ?? 1;
  const active = person.journeys?.active ?? 0;
  const last = Date.parse(person.lastSeenAt ?? new Date().toISOString());
  const items: TimelineItem[] = [];
  for (let j = 0; j < total; j++) {
    const seed = `${id}:j${j}`;
    const ir = irs[pseudoRandom(seed, irs.length)];
    if (ir === undefined) continue;
    const name = ir.meta?.name ?? ir.id;
    /* Each journey a day or two before the next, the newest ending at their last-seen time. */
    let at = last - (total - 1 - j) * (1 + pseudoRandom(`${seed}:gap`, 2)) * DAY_MS - 6 * 3_600_000;
    const stamp = () => new Date(at).toISOString();
    if (ir.trigger.type === 'event') {
      items.push({
        kind: 'event',
        at: stamp(),
        name: ir.trigger.event,
        payload: { source: 'web' },
      });
    }
    items.push({
      kind: 'entered',
      at: stamp(),
      workflow: ir.id,
      name,
      instanceId: `run_${seed.length}${j}${pseudoRandom(seed, 9999)}`,
    });
    const messages: { template: string; channel: string; nodeId: string }[] = [];
    walk(ir.flow, (node) => {
      if (node.type === 'message')
        messages.push({ template: node.template, channel: node.channel, nodeId: node.id });
    });
    for (const [m, message] of messages.slice(0, 3).entries()) {
      at += (1 + pseudoRandom(`${seed}:m${m}`, 3)) * 3_600_000;
      const bounced =
        person.messages?.undelivered === person.messages?.sent && (person.messages?.sent ?? 0) > 0;
      items.push({
        kind: 'message',
        at: stamp(),
        workflow: ir.id,
        template: message.template,
        channel: message.channel,
        nodeId: message.nodeId,
        status: bounced ? 'bounced' : 'delivered',
        reason: bounced ? 'mailbox does not exist' : null,
      });
      if (!bounced && pseudoRandom(`${seed}:o${m}`, 2) === 0) {
        at += 20 * 60_000;
        items.push({
          kind: 'opened',
          at: stamp(),
          template: message.template,
          channel: message.channel,
          machine: pseudoRandom(`${seed}:mpp${m}`, 5) === 0,
          userAgent: AGENTS[pseudoRandom(`${seed}:ua`, AGENTS.length)] ?? null,
          country:
            typeof person.properties?.country === 'string' ? person.properties.country : null,
        });
        if (pseudoRandom(`${seed}:c${m}`, 3) === 0) {
          at += 2 * 60_000;
          items.push({
            kind: 'clicked',
            at: stamp(),
            template: message.template,
            url: 'https://example.com/app?utm_source=sendwend',
            machine: false,
          });
        }
      }
    }
    if (j < total - active) {
      at += 3_600_000;
      const converted = pseudoRandom(`${seed}:conv`, 3) === 0;
      items.push({
        kind: 'finished',
        at: stamp(),
        workflow: ir.id,
        name,
        status: converted ? 'goal' : 'exited',
        converted,
      });
    }
  }
  if ((person.optedOut ?? []).length > 0) {
    items.push({
      kind: 'unsubscribed',
      at: new Date(last - 3_600_000).toISOString(),
      template: 'newsletter',
      topic: person.optedOut?.[0] === 'email' ? null : (person.optedOut?.[0] ?? null),
    });
  }
  /* Shift everything back so the newest entry is their last-seen time, never in the future. */
  const newest = Math.max(...items.map((item) => Date.parse(item.at)));
  const shift = Math.max(0, newest - last);
  for (const item of items) {
    item.at = new Date(Date.parse(item.at) - shift).toISOString();
    if (item.kind === 'message') item.messageId = demoMessageId(id, item);
  }
  /* Newest first; a stable sort keeps same-instant items in cause-then-effect order. */
  return items.reverse().sort((a, b) => b.at.localeCompare(a.at));
};

/* -------------------------------- Performance ------------------------------- */

/** When the demo project started taking events, and how many it took by a given day since. */
const FIRST_EVENT_DAY = dayIndex('2026-01-01');

/** One day of the engine: traffic grows slowly, weekends are quieter, and latency follows load. */
function performanceDay(date: string): Omit<PerformanceTotals, 'eventsTotal'> {
  const age = dayIndex(date) - FIRST_EVENT_DAY;
  const wobble = 0.85 + pseudoRandom(`perf:${date}:w`, 30) / 100;
  const weekday = parseDay(date).getDay();
  const load = (weekday === 0 || weekday === 6 ? 0.72 : 1) * wobble;
  const events = age < 0 ? 0 : Math.round((9_000 + age * 45) * load);
  const messages = Math.round(events * (0.2 + pseudoRandom(`perf:${date}:m`, 5) / 100));
  const startP50 = 16 + load * 10 + pseudoRandom(`perf:${date}:s`, 6);
  const sendP50 = 120 + load * 45 + pseudoRandom(`perf:${date}:d`, 30);
  return {
    events,
    messages,
    undelivered: Math.round(messages * (0.004 + pseudoRandom(`perf:${date}:u`, 8) / 1000)),
    failedRuns: pseudoRandom(`perf:${date}:f`, 6),
    startP50: events === 0 ? null : startP50,
    startP95: events === 0 ? null : startP50 * (3 + pseudoRandom(`perf:${date}:s95`, 20) / 10),
    sendP50: events === 0 ? null : sendP50,
    sendP95: events === 0 ? null : sendP50 * (2.6 + pseudoRandom(`perf:${date}:d95`, 18) / 10),
  };
}

function performanceFor(range: Pick<StatsRange, 'from' | 'to'>): PerformanceReport {
  let eventsTotal = 0;
  for (
    const day = parseDay('2026-01-01');
    isoDay(day) < range.from;
    day.setDate(day.getDate() + 1)
  ) {
    eventsTotal += performanceDay(isoDay(day)).events;
  }
  const days = daysIn(range).map((date) => {
    const day = performanceDay(date);
    eventsTotal += day.events;
    return Object.assign(day, { date, eventsTotal });
  });
  const sum = (key: 'events' | 'messages' | 'undelivered' | 'failedRuns') =>
    days.reduce((total, day) => total + day[key], 0);
  /* Stands in for a percentile over the range, which a real source reads from the raw rows. */
  const typical = (key: 'startP50' | 'startP95' | 'sendP50' | 'sendP95') => {
    const measured = days.map((day) => day[key]).filter((value) => value !== null);
    return measured.length === 0
      ? null
      : measured.reduce((total, value) => total + value, 0) / measured.length;
  };
  return {
    totals: {
      events: sum('events'),
      eventsTotal,
      messages: sum('messages'),
      undelivered: sum('undelivered'),
      failedRuns: sum('failedRuns'),
      startP50: typical('startP50'),
      startP95: typical('startP95'),
      sendP50: typical('sendP50'),
      sendP95: typical('sendP95'),
    },
    days,
  };
}

/**
 * One day of email as the providers answered it: a fraction of a percent bounces, a few in ten
 * thousand complain, and once in a while a stale list goes out and the hard bounces jump.
 */
/** The demo knows every count: none of them is unreported. */
type DemoDay = {
  [K in Exclude<keyof DeliverabilityTotals, 'suppressed' | 'suppressedBounced'>]: number;
};

function deliverabilityDay(date: string): DemoDay {
  const sent = Math.round(performanceDay(date).messages * 0.68);
  const stale = pseudoRandom(`deliv:${date}:stale`, 23) === 0;
  const bouncedHard = Math.round(
    sent * (stale ? 0.028 : 0.003 + pseudoRandom(`deliv:${date}:h`, 6) / 1000)
  );
  const bouncedSoft = Math.round(sent * (0.002 + pseudoRandom(`deliv:${date}:s`, 5) / 1000));
  const delivered = sent - bouncedHard - bouncedSoft;
  return {
    sent,
    delivered,
    bouncedHard,
    bouncedSoft,
    complained: Math.round(delivered * (0.0002 + pseudoRandom(`deliv:${date}:c`, 5) / 10_000)),
    unsubscribed: Math.round(delivered * (0.0015 + pseudoRandom(`deliv:${date}:u`, 15) / 10_000)),
  };
}

/** Hard bounces and complaints suppress the address; about two in five unsubscribes are from all email. */
const newlySuppressed = (day: DemoDay) =>
  day.bouncedHard + day.complained + Math.round(day.unsubscribed * 0.4);

function deliverabilityFor(range: Pick<StatsRange, 'from' | 'to'>): DeliverabilityReport {
  let suppressed = 1_200;
  for (
    const day = parseDay('2026-01-01');
    isoDay(day) < range.from;
    day.setDate(day.getDate() + 1)
  ) {
    suppressed += newlySuppressed(deliverabilityDay(isoDay(day)));
  }
  const days = daysIn(range).map((date) => {
    const day = deliverabilityDay(date);
    suppressed += newlySuppressed(day);
    return Object.assign(day, { date, suppressed });
  });
  const sum = (key: keyof DemoDay) => days.reduce((total, day) => total + day[key], 0);
  return {
    totals: {
      sent: sum('sent'),
      delivered: sum('delivered'),
      bouncedHard: sum('bouncedHard'),
      bouncedSoft: sum('bouncedSoft'),
      complained: sum('complained'),
      unsubscribed: sum('unsubscribed'),
      suppressed,
    },
    days,
  };
}

const messageLog = demoMessages(
  PEOPLE,
  (id) => timelineFor(id),
  WORKFLOWS.map((builder) => builder.toIR())
);

const irOf = (workflowName: string): WorkflowIR | undefined =>
  WORKFLOWS.map((builder) => builder.toIR()).find((ir) => ir.id === workflowName);

export const demoStats: StatsSource = {
  performance: performanceFor,
  deliverability: deliverabilityFor,
  segment: segmentFor,
  people: peopleFor,
  timeline: timelineFor,
  messageLog: (query) => messageLog.messageLog(query),
  message: (id) => messageLog.message(id),
  person: (id) => PEOPLE.find((person) => person.id === id) ?? null,
  /* Made-up tokens, for the test send's lookup: no provider knows them. */
  devices: (emailOrId) =>
    PEOPLE.filter(
      (person) => person.id === emailOrId || person.email === emailOrId.toLowerCase()
    ).map((person): DeviceOwner => ({
      id: person.id,
      name: String(person.properties?.name),
      email: person.email ?? '',
      devices: Array.from({ length: pseudoRandom(`${person.id}:devices`, 4) }, (_, i) => ({
        token: `demo-${person.id}-${i}-${pseudoRandom(`${person.id}:token:${i}`, 1_000_000)}`,
        platform: i % 2 === 0 ? 'ios' : 'android',
        updatedAt: new Date(Date.now() - (i * 9 + 1) * DAY_MS).toISOString(),
      })),
    })),
  segments: (): SegmentReport[] => SEGMENT_NAMES.map(segmentReportFor),
  profiles: (segmentName, { limit, offset }): ProfilePage => {
    const total = segmentReportFor(segmentName).size;
    const count = Math.max(0, Math.min(limit, total - offset));
    return {
      total,
      profiles: Array.from({ length: count }, (_, i) => profileFor(segmentName, offset + i)),
    };
  },
  reports: (): WorkflowReport[] => WORKFLOWS.map((builder) => reportFor(builder.toIR().id)),
  /* A made-up count, a little different each time it is asked, as a live audience is. */
  broadcastAudience: async (id): Promise<BroadcastAudience> => {
    await new Promise((resolve) => {
      setTimeout(resolve, 600);
    });
    const base = id === 'new_year_sale' ? 34_200 : 10_150;
    const audience = base + Math.floor(Math.random() * 40);
    // Where a typical audience lives; the rest have no time zone set
    const shares: [string, number][] = [
      ['America/New_York', 0.27],
      ['America/Los_Angeles', 0.14],
      ['Europe/London', 0.12],
      ['Europe/Berlin', 0.1],
      ['America/Chicago', 0.08],
      ['Asia/Singapore', 0.06],
      ['Asia/Tokyo', 0.05],
      ['Australia/Sydney', 0.04],
      ['Europe/Paris', 0.03],
      ['', 0.11],
    ];
    const timeZones = Object.fromEntries(
      shares.map(([zone, share]) => [zone, Math.round(audience * share)])
    );
    // The rounding's remainder goes to those without one, so the zones add up to the audience
    const counted = Object.values(timeZones).reduce((sum, count) => sum + count, 0);
    timeZones[''] = (timeZones[''] ?? 0) + audience - counted;
    return { audience, timeZones, countedAt: new Date().toISOString() };
  },
  /* Made-up launches: the monthly update ran three times; the sale ran once and is scheduled again. */
  broadcastRuns: (id): BroadcastRunReport[] => {
    const at = (days: number, hour = 9) => {
      const day = new Date(Date.now() + days * DAY_MS);
      day.setUTCHours(hour, 0, 0, 0);
      return day.toISOString();
    };
    if (id === 'new_year_sale') {
      // Last year's sale went out; this year's is scheduled
      return [
        { at: '2027-01-01T01:00:00.000Z', status: 'scheduled', entered: 0 },
        { at: at(-20), status: 'done', entered: 33_810, finishedAt: at(-20, 12) },
      ];
    }
    if (id !== 'product_update') return [];
    return [
      { at: at(-3), status: 'sending', entered: 3_412 },
      { at: at(-33), status: 'done', entered: 9_870, finishedAt: at(-33, 11) },
      { at: at(-40), status: 'canceled', entered: 1_204, finishedAt: at(-40, 9) },
      { at: at(-63), status: 'done', entered: 9_518, finishedAt: at(-63, 10) },
    ];
  },
  metrics: (workflowName, query) => metricsFor(workflowName, query),
  links: (workflowName, query) => linksFor(workflowName, query),
  messages: (workflowName, query) => {
    const ir = irOf(workflowName);
    return ir === undefined ? [] : messagesFor(ir, query);
  },
  nodeStats: (workflowName) => {
    const ir = irOf(workflowName);
    if (ir === undefined) return {};
    const stats: Record<string, number> = {};
    walk(ir.flow, (node) => {
      if (node.type === 'delay' || node.type === 'random_delay' || node.type === 'wait_until') {
        stats[node.id] = pseudoRandom(`${workflowName}:${node.id}`, 500);
      }
    });
    return stats;
  },
};

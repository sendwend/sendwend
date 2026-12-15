// Fill a database of its own with 90 days of simulated history, for a Studio with full charts:
//   pnpm backfill [days=90]
//   pnpm studio:backfill
// `pnpm seed` drives the real host, whose clock runs 8,640× faster, so it cannot leave weeks of
// history on real dates. This writes the rows the engine would have written instead, so every
// person, latency and failure in it is invented. Only the tables the Studio reads are filled: do
// not point a journey host at this database. Each run replaces the last one.
import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { compileConfig } from 'sendwend';
import { renderPostgresDdl } from 'sendwend/store';
import config from '../workflow.config.ts';

const url =
  process.env.BACKFILL_DATABASE_URL ?? 'postgres://postgres:pw@localhost:54321/workflow_backfill';
const database = new URL(url).pathname.slice(1);
// It empties the schema first, so it must never be handed a database somebody uses
if (!/^\w+_backfill$/.test(database)) {
  throw new Error(`refusing to replace "${database}": the database name must end in _backfill`);
}
const days = Number(process.argv[2] ?? 90);
if (!Number.isInteger(days) || days < 1) throw new Error('days must be a whole number above 0');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.now();
const today = new Date(now).setHours(0, 0, 0, 0);

/* --------------------------------- Chance ---------------------------------- */

let state = 20_261;
/** 0–1, the same sequence on every run (mulberry32). */
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const chance = (probability) => random() < probability;
const between = (low, high) => low + random() * (high - low);
const pick = (list) => list[Math.floor(random() * list.length)];
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
/** A latency: most close to the median, a long tail above it. */
const latency = (median, spread) => median * Math.exp(normal() * spread);

const uuidv7 = (ms) => {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Math.floor(ms), 0, 6);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

/* ---------------------------------- World ---------------------------------- */

const FIRST = 'Finn Lucas Felix Lena Ingrid Jonas Mateo Noah Sam Olivia Wen Aiko Priya Omar'.split(
  ' '
);
const LAST = 'Larsen Schmidt Rossi Ortiz Novak Moreau Fischer Costa Martin Silva Tanaka Khan'.split(
  ' '
);
const COUNTRIES = ['US', 'US', 'DE', 'GB', 'FR', 'JP', 'BR', 'IN', 'CA', 'SG'];
const AGENTS = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];
/** Each email's call to action (src/email), and whether unsubscribing covers it. */
const SITE = 'https://sendwend.com';
const TEMPLATES = {
  welcome: { url: `${SITE}/projects/new`, topic: null },
  nudge: { url: `${SITE}/templates`, topic: 'tips' },
  pro_reminder: { url: `${SITE}/checkout`, topic: 'tips' },
  cart_reminder: { url: `${SITE}/checkout`, topic: 'tips' },
  last_chance: { url: `${SITE}/checkout`, topic: 'tips' },
  miss_you: { url: `${SITE}/changelog`, topic: 'tips' },
  still_there: { url: SITE, topic: 'tips' },
  trial_ending: { url: `${SITE}/billing`, topic: 'tips' },
  winback_offer: { url: `${SITE}/billing?offer=WINBACK30`, topic: 'tips' },
  review_request: { url: `${SITE}/feedback`, topic: 'tips' },
};
/** The other channels' templates: pushes go to the person's device, the rest to a team channel. */
const CHANNELS = {
  cart_expiring: 'push',
  trial_last_day: 'push',
  offer_ending: 'push',
  team_trial_started: 'slack',
  team_customer_cancelled: 'slack',
  community_new_member: 'discord',
  community_new_customer: 'discord',
};
/** One bad afternoon at the email provider, three weeks ago: slow, and refusing some messages. */
const outage = { from: today - 21 * DAY + 13 * HOUR, to: today - 21 * DAY + 19 * HOUR };
const inOutage = (at) => at >= outage.from && at < outage.to;

const rows = {
  profile: [],
  device: [],
  event: [],
  entry: [],
  instance: [],
  message: [],
  message_link: [],
  message_open: [],
  message_click: [],
  suppression: [],
  segment_member: [],
  segment_snapshot: [],
};
const date = (ms) => (ms === null ? null : new Date(Math.round(ms)));
const hashes = new Map(
  config.workflows.map((builder) => {
    const ir = builder.toIR();
    return [ir.id, ir.contentHash];
  })
);

/** Sends one push, Slack or Discord message as the engine records it; no push without a device. */
function post(user, run, node, template, at) {
  const push = CHANNELS[template] === 'push';
  if (at > now || (push && user.device === undefined)) return;
  const id = uuidv7(at);
  const refused = push && chance(0.02);
  const took = latency(push ? 140 : 260, 0.5);
  const delivered = refused || at + took > now ? null : at + took;
  // Apple says it took a push, not that the phone got it: the app reports that itself
  const arrived = delivered !== null && push && chance(0.95) ? delivered + latency(900, 1) : null;
  const tapped = arrived === null ? null : arrived + latency(40 * MINUTE, 1.2);
  const opened = tapped !== null && tapped <= now && chance(0.12);
  rows.message.push({
    id,
    idempotency_key: `${run.instance_id}:${node}${push ? `:${user.device.token}` : ''}`,
    workflow: run.workflow,
    instance_id: run.instance_id,
    node_id: node,
    template,
    channel: push ? `push_${user.device.platform}` : CHANNELS[template],
    user_id: user.id,
    topic: push ? 'tips' : null,
    sent_at: date(at),
    claimed_at: date(at + 4),
    delivered_at: date(delivered),
    device_delivered_at: push && user.device.platform === 'ios' ? date(arrived) : null,
    undelivered_reason: refused ? 'Unregistered' : null,
    opened_at: opened ? date(tapped) : null,
    human_opened_at: opened ? date(tapped) : null,
    clicked_at: null,
    human_clicked_at: null,
    unsubscribed_at: null,
  });
  if (opened) {
    rows.message_open.push({
      id: uuidv7(tapped),
      message_id: id,
      opened_at: date(tapped),
      machine: false,
      user_agent: null,
      country: null,
    });
  }
}

/** Sends one email as the engine records it; nothing for someone who opted out of its topic. */
function send(user, run, node, template, at) {
  const { url: link, topic } = TEMPLATES[template];
  if (at > now || (topic !== null && user.optedOutAt <= at)) return;
  const bad = inOutage(at);
  const id = uuidv7(at);
  const refused = chance(bad ? 0.22 : 0.006);
  const took = latency(bad ? 2400 : 180, bad ? 0.7 : 0.55) + (chance(0.01) ? 4000 : 0);
  const delivered = refused || at + took > now ? null : at + took;
  const message = {
    id,
    idempotency_key: `${run.instance_id}:${node}`,
    workflow: run.workflow,
    instance_id: run.instance_id,
    node_id: node,
    template,
    channel: 'email',
    user_id: user.id,
    topic,
    sent_at: date(at),
    claimed_at: date(at + 4),
    delivered_at: date(delivered),
    device_delivered_at: null,
    undelivered_reason: refused ? 'MessageRejected' : null,
    opened_at: null,
    human_opened_at: null,
    clicked_at: null,
    human_clicked_at: null,
    unsubscribed_at: null,
  };
  rows.message.push(message);
  rows.message_link.push({ message_id: id, position: 0, url: link, purpose: null });
  if (delivered === null) return;

  const opened = (when, machine) => {
    if (when > now) return false;
    rows.message_open.push({
      id: uuidv7(when),
      message_id: id,
      opened_at: date(when),
      machine,
      user_agent: machine ? 'Mozilla/5.0' : user.agent,
      country: user.country,
    });
    if (message.opened_at === null || when < message.opened_at) message.opened_at = date(when);
    if (!machine) message.human_opened_at = date(when);
    return true;
  };
  // Apple's Mail Privacy Protection fetches the pixel by itself, soon after delivery
  if (user.prefetches) opened(delivered + between(5_000, 10 * MINUTE), true);
  const read = delivered + latency(3 * HOUR, 1.1);
  if (!chance(template === 'welcome' ? 0.55 : 0.33) || !opened(read, false)) return;
  const follow = read + between(5_000, 3 * MINUTE);
  if (chance(0.22) && follow <= now) {
    rows.message_click.push({
      id: uuidv7(follow),
      message_id: id,
      position: 0,
      url: link,
      clicked_at: date(follow),
      machine: false,
      user_agent: user.agent,
      country: user.country,
    });
    message.clicked_at = message.human_clicked_at = date(follow);
  } else if (topic !== null && chance(0.02) && follow <= now) {
    message.unsubscribed_at = date(follow);
    user.optedOutAt = follow;
    rows.suppression.push({ user_id: user.id, channel: 'email', topic, ts: date(follow) });
  }
}

/**
 * Plays one journey for one person. `steps` are `{ at, node, template? }` in order: where the run
 * stands from that moment, and what it sends there; the last one completes it. `goalAt` ends the
 * journey early when it falls before the end, as a goal does.
 */
function journey(user, workflow, occurrence, triggeredAt, steps, goalAt = Infinity, exitAt) {
  if (triggeredAt > now) return;
  const hash = hashes.get(workflow);
  const run = {
    workflow,
    instance_id: `${workflow}-${hash.slice(0, 8)}-${user.id}`,
    user_id: user.id,
  };
  const claimed = triggeredAt + latency(9, 0.5);
  const admitted = claimed + latency(24, 0.75) + (chance(0.004) ? between(800, 3000) : 0);
  const failed = chance(0.004);
  const end = steps.at(-1).at;
  const stop = Math.min(goalAt, exitAt ?? Infinity, end);
  let status = 'running';
  if (failed) status = 'failed';
  else if (stop <= now) status = stop === end ? 'completed' : stop === goalAt ? 'goal' : 'exited';
  const finished = failed ? admitted + 40 : status === 'running' ? null : stop + 30;

  let current = steps[0];
  for (const step of steps) {
    if (failed || step.at > now || step.at > stop || (step.at === stop && status !== 'completed'))
      break;
    current = step;
    if (step.template !== undefined) {
      const deliver = step.template in CHANNELS ? post : send;
      deliver(user, run, step.node, step.template, Math.max(step.at, admitted + 5));
    }
  }
  rows.entry.push({
    ...run,
    occurrence,
    hash,
    status,
    ts: date(triggeredAt),
    claimed_at: date(claimed),
    admitted_at: date(admitted),
  });
  rows.instance.push({
    ...run,
    entered_at: date(admitted),
    node_id: current.node,
    node_at: date(Math.max(current.at, admitted)),
    status,
    finished_at: date(finished),
    converted_at: status === 'goal' ? date(goalAt) : null,
  });
}

/* ---------------------------------- People --------------------------------- */

const people = [];
for (let index = 0; index < days; index++) {
  // Local midnights by calendar day, so a clock change does not shift the rest of the history
  const midnight = new Date(today);
  midnight.setDate(midnight.getDate() - (days - 1 - index));
  const weekend = midnight.getDay() === 0 || midnight.getDay() === 6;
  const signups = (6 + (20 * index) / days) * (weekend ? 0.6 : 1) * between(0.75, 1.25);
  for (let i = 0; i < signups; i++) {
    const hour = Math.min(23.9, Math.max(0.1, 14 + normal() * 4.5));
    const at = midnight.getTime() + hour * HOUR;
    if (at <= now) people.push({ signedUpAt: at });
  }
}
people.sort((a, b) => a.signedUpAt - b.signedUpAt);

for (const [index, user] of people.entries()) {
  const first = pick(FIRST);
  const last = pick(LAST);
  const start = user.signedUpAt;
  Object.assign(user, {
    id: `u_${String(index + 1).padStart(5, '0')}`,
    agent: pick(AGENTS),
    country: pick(COUNTRIES),
    prefetches: chance(0.35),
    optedOutAt: Infinity,
  });
  // Two in three have the app, and with it a phone to push to
  if (chance(0.66)) {
    user.device = { platform: chance(0.6) ? 'ios' : 'android', token: `simulated-${user.id}` };
    const at = date(Math.min(now, start + between(MINUTE, HOUR)));
    rows.device.push({ ...user.device, user_id: user.id, created_at: at, updated_at: at });
  }
  const event = (name, at, payload = {}) => {
    if (at > now) return;
    const id = uuidv7(at);
    rows.event.push({ id, event_id: id, user_id: user.id, name, ts: date(at), payload });
  };

  // Logins: a visit every day or two until they drift away; some come back after a quiet spell
  const logins = [start + between(20_000, 5 * MINUTE)];
  let stretchEnd = start + latency(16 * DAY, 1.1);
  for (;;) {
    let next = logins.at(-1) - Math.log(1 - random()) * 1.7 * DAY + HOUR;
    if (next > stretchEnd) {
      if (!chance(0.3)) break;
      next = logins.at(-1) + between(7.2, 12) * DAY;
      stretchEnd = next + latency(10 * DAY, 0.9);
    }
    if (next > now) break;
    logins.push(next);
  }

  const activatedAt = chance(0.58) ? start + latency(14 * HOUR, 1.2) : Infinity;
  const trialAt = chance(0.35) ? start + between(10 * MINUTE, 2 * DAY) : Infinity;
  const checkoutAt = chance(0.42) ? start + latency(3 * DAY, 1) : Infinity;
  const purchasedAt = chance(0.42) ? checkoutAt + latency(5 * HOUR, 1.3) : Infinity;
  const cancelledAt = chance(0.16) ? purchasedAt + between(9, 45) * DAY : Infinity;
  const boughtAgainAt = chance(0.18) ? cancelledAt + between(1, 8) * DAY : Infinity;

  event('sign_up', start, { method: pick(['google', 'email', 'github']) });
  for (const at of logins) event('login', at);
  event('activated', activatedAt);
  event('trial_started', trialAt);
  const proAtCheckout = chance(0.12);
  event('checkout_started', checkoutAt, { plan: proAtCheckout ? 'pro' : 'free' });
  event('purchased', purchasedAt);
  event('subscription_cancelled', cancelledAt, {
    reason: pick(['too expensive', 'missing a feature', 'not using it']),
  });
  event('purchased', boughtAgainAt);

  const paying = (purchasedAt <= now && cancelledAt > now) || boughtAgainAt <= now;
  const pro = paying || (proAtCheckout && checkoutAt <= now);
  rows.profile.push({
    user_id: user.id,
    props: {
      name: `${first} ${last}`,
      locale: user.country === 'SG' ? 'zh-CN' : 'en-US',
      email: `${first}.${last}${index + 1}@example.com`.toLowerCase(),
      plan: pro ? 'pro' : 'free',
    },
  });

  /* The six journeys of src/workflows.ts, with the node ids the engine gives them. */
  journey(
    user,
    'welcome',
    `sign_up-${user.id}`,
    start,
    [
      { at: start, node: '0', template: 'welcome' },
      { at: start + 500, node: '1', template: 'community_new_member' },
      { at: start + 1000, node: '2' },
      { at: start + 3 * DAY, node: '3', template: 'nudge' },
    ],
    activatedAt
  );
  const reminded = checkoutAt + HOUR;
  journey(
    user,
    'checkout_recovery',
    `checkout_started-${user.id}`,
    checkoutAt,
    proAtCheckout
      ? [
          { at: checkoutAt, node: '0' },
          { at: reminded, node: '1.c0.0', template: 'pro_reminder' },
        ]
      : [
          { at: checkoutAt, node: '0' },
          { at: reminded, node: '1.o.0', template: 'cart_reminder' },
          { at: reminded + 1000, node: '1.o.1' },
          { at: reminded + 20 * HOUR, node: '1.o.2', template: 'cart_expiring' },
          { at: reminded + 20 * HOUR + 1000, node: '1.o.3' },
          { at: reminded + DAY, node: '1.o.4', template: 'last_chance' },
        ],
    purchasedAt
  );
  journey(
    user,
    'trial_ending',
    `trial_started-${user.id}`,
    trialAt,
    [
      { at: trialAt, node: '0', template: 'team_trial_started' },
      { at: trialAt + 1000, node: '1' },
      { at: trialAt + 11 * DAY, node: '2', template: 'trial_ending' },
      { at: trialAt + 11 * DAY + 1000, node: '3' },
      { at: trialAt + 13 * DAY, node: '4', template: 'trial_last_day' },
    ],
    purchasedAt > trialAt ? purchasedAt : Infinity
  );
  journey(
    user,
    'winback',
    `subscription_cancelled-${user.id}`,
    cancelledAt,
    [
      { at: cancelledAt, node: '0', template: 'team_customer_cancelled' },
      { at: cancelledAt + 1000, node: '1' },
      { at: cancelledAt + 7 * DAY, node: '2', template: 'winback_offer' },
      { at: cancelledAt + 7 * DAY + 1000, node: '3' },
      { at: cancelledAt + 12 * DAY, node: '4', template: 'offer_ending' },
    ],
    boughtAgainAt
  );
  journey(user, 'post_purchase', `purchased-${user.id}`, purchasedAt, [
    { at: purchasedAt, node: '0', template: 'community_new_customer' },
    { at: purchasedAt + 1000, node: '1' },
    { at: purchasedAt + 2 * DAY, node: '2', template: 'review_request' },
  ]);

  // The stretches without a login for 7 days: the inactive segment, and what re-engagement follows
  user.quiet = [];
  for (const [i, at] of logins.entries()) {
    const until = logins[i + 1] ?? Infinity;
    if (until - at > 7 * DAY) user.quiet.push({ from: at + 7 * DAY, to: until });
  }
  const gone = user.quiet[0];
  if (gone !== undefined) {
    const from = gone.from + between(0, 5 * MINUTE);
    const back = gone.to <= from + 3 * DAY ? Math.max(gone.to, from + MINUTE) : undefined;
    journey(
      user,
      'reengagement',
      `$segment:inactive_7d:${Math.round(gone.from)}`,
      from,
      [
        { at: from, node: '0', template: 'miss_you' },
        { at: from + 1000, node: '1' },
        { at: from + 3 * DAY, node: '3', template: 'still_there' },
      ],
      Infinity,
      back
    );
  }

  /* When each segment holds this person, as [from, to) spans. */
  const purchases = [purchasedAt, boughtAgainAt].filter((at) => at <= now);
  user.spans = {
    activated: [{ from: activatedAt, to: Infinity }],
    pro_users: [
      {
        from: proAtCheckout ? checkoutAt : purchasedAt,
        to: proAtCheckout ? Infinity : cancelledAt,
      },
      { from: boughtAgainAt, to: Infinity },
    ],
    inactive_7d: user.quiet,
    purchasers: purchases.map((at) => ({ from: at, to: at + 30 * DAY })),
  };
}

const segments = config.segments.map((segment) => segment.id);
for (const segment of segments) {
  const holds = (user, at) => user.spans[segment].find((span) => span.from <= at && at < span.to);
  for (const user of people) {
    const span = holds(user, now);
    if (span) rows.segment_member.push({ segment, user_id: user.id, ts: date(span.from) });
  }
  for (let at = now - days * DAY; at <= now; at += 6 * HOUR) {
    const size = people.reduce((count, user) => count + (holds(user, at) ? 1 : 0), 0);
    rows.segment_snapshot.push({ segment, taken_at: date(at), size });
  }
}

/* ---------------------------------- Write ---------------------------------- */

const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';
const admin = postgres(adminUrl.href, { max: 1 });
const existing = await admin`select 1 from pg_database where datname = ${database}`;
if (existing.length === 0) await admin`create database ${admin(database)}`;
await admin.end();

const sql = postgres(url, { max: 1, onnotice: () => {} });
// One transaction: the Studio sees the old history or the new one, never half of either
await sql.begin(async (tx) => {
  await tx`drop schema if exists workflow cascade`;
  await tx.unsafe(renderPostgresDdl());
  // The definitions as a deploy stores them: the Studio's search reads them
  const bundle = compileConfig(config);
  for (const { id, condition, contentHash } of bundle.segments) {
    await tx`insert into workflow.segment (id, condition, hash)
      values (${id}, ${tx.json(condition)}, ${contentHash})`;
  }
  for (const ir of bundle.workflows) {
    const { id: workflow, contentHash: hash, trigger } = ir;
    const reentry = tx.json(ir.reentry);
    await tx`insert into workflow.ir (content_hash, ir) values (${hash}, ${tx.json(ir)})`;
    if (trigger.type === 'event') {
      await tx`insert into workflow.trigger (workflow, hash, event, visitors, reentry)
        values (${workflow}, ${hash}, ${trigger.event}, false, ${reentry})`;
    } else if (trigger.type === 'segment') {
      await tx`insert into workflow.segment_trigger (workflow, hash, segment, reentry)
        values (${workflow}, ${hash}, ${trigger.segment}, ${reentry})`;
    } else {
      throw new Error(`the backfill writes no ${trigger.type} trigger (${workflow})`);
    }
  }
  for (const [table, records] of Object.entries(rows)) {
    for (let i = 0; i < records.length; i += 2000) {
      await tx`insert into ${tx(`workflow.${table}`)} ${tx(records.slice(i, i + 2000))}`;
    }
  }
});
await sql`analyze`;
await sql.end();

console.log(`${days} days of simulated history in "${database}" (none of it happened):`);
for (const [table, records] of Object.entries(rows)) {
  console.log(`  ${table.padEnd(17)}${records.length.toLocaleString().padStart(8)}`);
}

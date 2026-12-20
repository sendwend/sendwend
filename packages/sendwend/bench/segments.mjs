// What segments cost on Postgres: seeding new segments over a user base, the refresh each
// write pays, and the sweep that catches time-based conditions when the clock moves on. The
// host functions run in this process against a Postgres of your own; journeys are not run (a
// fake Workflow binding records the starts).
//
//   pnpm build && BENCH_DATABASE_URL=postgres://… node bench/segments.mjs
//
// BENCH_USERS (default 10000) sizes the user base, BENCH_WRITES (default 1000) the writes timed
// one by one, BENCH_KEEP=1 keeps the schema afterwards. BENCH_DIST points at another build's `dist` to measure that version with the same
// scenario (the host API it uses, `ingestBatch`, `deployBundle` and `sweepSegments`, has not
// changed since 12.x). It creates and drops its own schema and prints a markdown table.
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';

const DIST = pathToFileURL(
  `${process.env.BENCH_DIST ?? new URL('../dist', import.meta.url).pathname}/`
);
const load = (path) => import(new URL(path, DIST).href);
const sw = await load('index.mjs');
const { ingestBatch } = await load('host/batch.mjs');
const { deployBundle, sweepSegments } = await load('host/ingest.mjs');
const { postgresJsClient } = await load('postgres-js.mjs');
const { PostgresJourneyStore } = await load('store/index.mjs');
const { renderPostgresDdl } = await load('store/tables.mjs');

const URL_ = process.env.BENCH_DATABASE_URL;
if (!URL_) throw new Error('BENCH_DATABASE_URL is required');
const USERS = Number(process.env.BENCH_USERS ?? 10_000);
const WRITES = Number(process.env.BENCH_WRITES ?? 1000);
const SCHEMA = 'workflow_segbench';
const DAY = 86_400_000;
const NOW = Date.now();

const { and, not, performed, eq, gte, reachable, segment, event, user, trigger, workflow } = sw;
const e = event();
const u = user();
const once = { mode: 'never' };
const segments = [
  segment({ id: 'active_7d', condition: performed(e.login, { within: '7 days' }) }),
  segment({
    id: 'dormant_3d',
    condition: and(performed(e.login), not(performed(e.login, { within: '3 days' }))),
  }),
  segment({ id: 'pro', condition: eq(u.plan, 'pro') }),
  segment({
    id: 'buyer_reachable',
    condition: and(performed(e.buy, { count: 3 }), reachable('email')),
  }),
  segment({ id: 'big_spender', condition: and(eq(u.plan, 'pro'), gte(u.spent, 500)) }),
];
const flow = (id, s) => workflow({ id, reentry: once, trigger: trigger.enters(s) }).delay('1 day');
const base = { database: { schema: SCHEMA }, templates: {} };
const plain = sw.defineConfig({
  ...base,
  workflows: [
    workflow({ id: 'noop', reentry: once, trigger: trigger.event(e.noop) }).delay('1 day'),
  ],
});
const withSegments = sw.defineConfig({
  ...base,
  segments,
  workflows: [flow('winback', segments[1]), flow('welcome_active', segments[0])],
});

class Binding {
  created = 0;
  async create({ id }) {
    this.created += 1;
    return this.instance(id);
  }
  async get(id) {
    return this.instance(id);
  }
  instance(id) {
    return { id, sendEvent: async () => {}, status: async () => ({ status: 'running' }) };
  }
}

const sql = postgres(URL_, { max: 16, onnotice: () => {} });
/** BENCH_PROFILE=1: time each statement, and print where each phase's time went. */
const PROFILE = process.env.BENCH_PROFILE === '1';
const statements = new Map();
function profiled(client) {
  const wrap = (target) =>
    new Proxy(target, {
      get(object, key) {
        const value = Reflect.get(object, key);
        if (key === 'query') {
          return async (text, params) => {
            const t = performance.now();
            try {
              return await value.call(object, text, params);
            } finally {
              const name = text.replace(/\s+/g, ' ').trim().slice(0, 90);
              const entry = statements.get(name) ?? { calls: 0, ms: 0 };
              entry.calls += 1;
              entry.ms += performance.now() - t;
              statements.set(name, entry);
            }
          };
        }
        if (key === 'transaction') {
          return (fn, ...rest) => value.call(object, (tx) => fn(wrap(tx)), ...rest);
        }
        return typeof value === 'function' ? value.bind(object) : value;
      },
    });
  return wrap(client);
}
function report(phase) {
  if (!PROFILE) return;
  const top = [...statements].sort((a, b) => b[1].ms - a[1].ms).slice(0, 12);
  console.log(`\n#### ${phase}: statements by total time\n`);
  for (const [name, { calls, ms: total }] of top) {
    console.log(`${total.toFixed(0).padStart(7)} ms ${String(calls).padStart(6)}x  ${name}`);
  }
  statements.clear();
}
const client = postgresJsClient(sql);
const store = new PostgresJourneyStore(PROFILE ? profiled(client) : client, { schema: SCHEMA });
const env = { JOURNEY: new Binding(), ENVIRONMENT: 'development' };

/** A deterministic pseudo-random stream, so both versions see the same users. */
let seed = 42;
const rand = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
  return seed / 2 ** 31;
};
const pick = (n) => Math.floor(rand() * n);

function userBatch(i) {
  const logins = 1 + pick(5);
  const buys = pick(6);
  const events = [];
  for (let k = 0; k < logins; k++) {
    events.push({ event: 'login', payload: {}, id: `l${i}-${k}`, ts: NOW - pick(30 * DAY) });
  }
  for (let k = 0; k < buys; k++) {
    events.push({ event: 'buy', payload: {}, id: `b${i}-${k}`, ts: NOW - pick(60 * DAY) });
  }
  return {
    userId: `user${i}`,
    at: NOW - 60 * DAY,
    profile: {
      plan: rand() < 0.2 ? 'pro' : 'free',
      spent: pick(1000),
      ...(rand() < 0.7 ? { email: `user${i}@example.com` } : {}),
    },
    events,
  };
}

async function inParallel(count, concurrency, work) {
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < count) await work(next++);
    })
  );
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const ms = (value) => `${value.toFixed(1)} ms`;
const seconds = (value) => `${(value / 1000).toFixed(1)} s`;

async function seeding() {
  const rows = await sql.unsafe(
    `SELECT count(*)::int AS n FROM "${SCHEMA}".segment WHERE seeding_since IS NOT NULL`
  );
  return rows[0].n;
}
async function members() {
  const rows = await sql.unsafe(
    `SELECT segment, count(*)::int AS n FROM "${SCHEMA}".segment_member GROUP BY segment ORDER BY segment`
  );
  return Object.fromEntries(rows.map((row) => [row.segment, row.n]));
}

async function main() {
  await sql.unsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await sql.unsafe(renderPostgresDdl(SCHEMA));
  const version = JSON.parse(
    await (await import('node:fs/promises')).readFile(new URL('../package.json', DIST), 'utf8')
  ).version;
  const results = [];

  await deployBundle(env, sw.compileConfig(plain), store, { config: plain });
  let started = performance.now();
  await inParallel(USERS, 16, (i) => ingestBatch(env, userBatch(i), store));
  statements.clear();
  results.push(['Load users (16 at a time, no segments)', seconds(performance.now() - started)]);

  // Seeding: deploy five new segments, sweep until every one is established
  started = performance.now();
  await deployBundle(env, sw.compileConfig(withSegments), store, { config: withSegments });
  let sweeps = 0;
  while ((await seeding()) > 0 && sweeps < 500) {
    await sweepSegments(env, store, NOW);
    sweeps += 1;
  }
  results.push([
    `Seed 5 segments over ${USERS} users`,
    `${seconds(performance.now() - started)} (${sweeps} sweeps)`,
  ]);
  report('seed');
  const seeded = await members();

  // Writes: one event for a random user, timed one by one, segments refreshed inline
  const latencies = [];
  for (let k = 0; k < WRITES; k++) {
    const i = pick(USERS);
    const batch = {
      userId: `user${i}`,
      events: [{ event: k % 3 === 0 ? 'buy' : 'login', payload: {}, id: `w${k}`, ts: NOW }],
    };
    const t = performance.now();
    await ingestBatch(env, batch, store);
    latencies.push(performance.now() - t);
  }
  report('writes');
  latencies.sort((a, b) => a - b);
  results.push([
    `Ingest one event (${WRITES} writes)`,
    `p50 ${ms(quantile(latencies, 0.5))}, p95 ${ms(quantile(latencies, 0.95))}, p99 ${ms(quantile(latencies, 0.99))}`,
  ]);

  // The clock moves on 8 days: time-based memberships change with no write
  started = performance.now();
  let clockSweeps = 0;
  let evaluated = 0;
  for (;;) {
    const result = await sweepSegments(env, store, NOW + 8 * DAY);
    clockSweeps += 1;
    evaluated += result.evaluated;
    if (result.finished || clockSweeps >= 200) break;
  }
  results.push([
    'Sweep after the clock moves 8 days',
    `${seconds(performance.now() - started)} (${clockSweeps} sweeps, ${evaluated} users evaluated)`,
  ]);
  const later = await members();

  // A second sweep with nothing to do: the steady-state cost of the cron
  started = performance.now();
  await sweepSegments(env, store, NOW + 8 * DAY + 60_000);
  results.push(['Idle sweep (nothing changed)', ms(performance.now() - started)]);

  console.log(`\n### sendwend ${version}, ${USERS} users\n`);
  console.log('| Measure | Result |\n| --- | --- |');
  for (const [name, value] of results) console.log(`| ${name} | ${value} |`);
  console.log(`\nMembers after seeding: ${JSON.stringify(seeded)}`);
  console.log(`Members after the clock moved: ${JSON.stringify(later)}`);
  console.log(`Journeys started: ${env.JOURNEY.created}`);
  // BENCH_KEEP=1 leaves the data, to look at plans afterwards
  if (process.env.BENCH_KEEP !== '1') await sql.unsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
}

try {
  await main();
} finally {
  await sql.end({ timeout: 5 });
}

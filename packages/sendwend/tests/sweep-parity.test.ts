// The segment sweep has two ways to write a membership: in bulk (`applySegmentVerdicts`, with
// `getProfiles` for the evaluator's batches) and user by user (`refreshSegments`). Both must
// arrive at the same memberships and start the same journeys. Random worlds, swept once while
// the segments are seeded and once after the facts changed, each world swept both ways: a rule
// changed in one path and not the other fails here.
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { deployBundle, sweepSegments } from '../src/host/ingest';
import {
  and,
  compileBundle,
  eq,
  gt,
  not,
  performed,
  segment,
  trigger,
  workflow,
} from '../src/index';
import { JourneyFactSource } from '../src/store/facts';
import type { JourneyStore } from '../src/store/index';
import { makeEnv } from './fake-cloudflare';
import { e, firstTimeRecovery, u } from './fixtures';
import { pgliteDatabase, truncateAll } from './pglite';

let db: Awaited<ReturnType<typeof pgliteDatabase>>;
beforeAll(async () => {
  db = await pgliteDatabase();
}, 30_000);
beforeEach(async () => {
  await truncateAll(db.pg);
});
afterAll(async () => {
  await db.close();
});

/** A small deterministic generator (mulberry32), so a failing seed can be replayed. */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The store as a store without the bulk paths sees it. */
const perUser = (store: JourneyStore): JourneyStore =>
  new Proxy(store, {
    get(target, key, receiver) {
      if (key === 'applySegmentVerdicts' || key === 'getProfiles') return undefined;
      return Reflect.get(target, key, receiver);
    },
  });

const USERS = 260;

async function world(seed: number, bulk: boolean) {
  await truncateAll(db.pg);
  const { env } = makeEnv();
  const store = db.store;
  const view = bulk ? store : perUser(store);
  // A segment a journey starts from, one nothing starts from, and one only the evaluator decides
  // (docs_count is sometimes stored as a string: a comparison across types)
  const routed = segment({
    id: 'routed',
    condition: and(gt(u.docs_count, 50), not(performed(e.login))),
  });
  const plain = segment({ id: 'plain', condition: eq(u.subscription_plan, 'pro') });
  const mixed = segment({ id: 'mixed', condition: gt(u.docs_count, 30) });
  const flow = workflow({
    id: 'welcome',
    reentry: { mode: 'concurrent' },
    trigger: trigger.enters(routed),
  }).email(firstTimeRecovery);
  await deployBundle(
    env,
    compileBundle({ segments: [routed, plain, mixed], workflows: [flow] }),
    store
  );

  const next = random(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)];
  const docs = () => {
    const n = Math.floor(next() * 100);
    return pick([n, String(n), undefined]);
  };
  const ids = Array.from({ length: USERS }, (_, i) => `u${String(i).padStart(4, '0')}`);
  const t0 = Date.now() - 60_000;
  let eventId = 0;
  const login = (userId: string, ts: number) =>
    store.insertEvent({ id: `e${eventId++}`, userId, event: 'login', ts, payload: {} });
  for (const userId of ids) {
    const count = docs();
    await store.mergeProfile(userId, {
      subscription_plan: pick(['free', 'pro', 'business']),
      ...(count === undefined ? {} : { docs_count: count }),
    });
    if (next() < 0.25) await login(userId, t0);
    // Memberships from before the segments changed, matching or not
    for (const id of ['routed', 'plain', 'mixed']) {
      if (next() < 0.15) await store.addSegmentMember(id, userId, t0, []);
    }
  }

  const sweep = async () => {
    let started = 0;
    for (let i = 0; i < 20; i++) {
      const result = await sweepSegments(env, view);
      started += result.started.length;
      if (result.finished) return started;
    }
    throw new Error('the sweep did not finish');
  };
  // Seeded: nothing starts, whatever path wrote the memberships
  const seeding = await sweep();

  // The facts move on; the second sweep owes a start to whoever enters `routed`
  for (const userId of ids) {
    const roll = next();
    if (roll < 0.2) {
      const count = docs();
      await store.mergeProfile(userId, { docs_count: count ?? null });
    } else if (roll < 0.3) {
      await store.mergeProfile(userId, { subscription_plan: pick(['free', 'pro']) });
    } else if (roll < 0.35) {
      await login(userId, Date.now() - 1000);
    }
  }
  const after = await sweep();

  const members = await db.client.query<{ segment: string; user_id: string }>(
    `SELECT segment, user_id FROM workflow.segment_member ORDER BY segment, user_id`
  );
  const owed = await db.client.query<{ segment: string; user_id: string }>(
    `SELECT segment, user_id FROM workflow.segment_start ORDER BY segment, user_id`
  );
  return {
    started: { seeding, after },
    members: members.map((row) => `${row.segment}:${row.user_id}`),
    owed: owed.map((row) => `${row.segment}:${row.user_id}`),
  };
}

test.each([1, 2, 3])(
  'world %i: the bulk paths and the per-user path reach the same memberships and starts',
  async (seed) => {
    const expected = await world(seed, false);
    const actual = await world(seed, true);
    expect(actual).toEqual(expected);
    // A world that exercises something: members on both sides, and journeys started after seeding
    expect(expected.started.seeding).toBe(0);
    expect(expected.started.after).toBeGreaterThan(0);
    expect(expected.members.length).toBeGreaterThan(0);
  },
  60_000
);

test("every fact a condition can read is in the stamp the sweep's bulk writes are checked on", () => {
  // What PostgresJourneyStore's factStamp covers, per JourneyFactSource read. A new read means a
  // new kind of fact: add it to the stamp, then here
  const covered: Record<string, string> = {
    getProperty: 'the profile',
    countEvents: 'the events (pageEventPayloads too)',
    isSuppressed: 'the opt-outs',
    listDevices: 'the devices',
    getSegmentCondition: 'not a fact about the user: the deployed definitions',
  };
  const reads = Object.getOwnPropertyNames(JourneyFactSource.prototype).filter(
    (name) => name !== 'constructor'
  );
  expect([...reads].sort()).toEqual(Object.keys(covered).sort());
});

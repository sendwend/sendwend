import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  deployBundle,
  forgetUser,
  identifyUser,
  ingestEvent,
  sweepSegments,
} from '../src/host/ingest';
import { compileBundle, eq, not, performed, segment, trigger, workflow } from '../src/index';
import { makeEnv } from './fake-cloudflare';
import { e, firstTimeRecovery, u } from './fixtures';
import { type PgliteDatabase, pgliteDatabase, seeded, truncateAll } from './pglite';

/**
 * The segment engine (store/segments.ts) end to end: membership kept on every write, the starts
 * an entry owes, the re-check of what changes by the clock, and seeding. Multi-connection races
 * are in tests/integration (real Postgres); the rules are here.
 */

const DAY = 86_400_000;

let database: PgliteDatabase;
beforeAll(async () => {
  database = await pgliteDatabase();
}, 30_000);
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  await truncateAll(database.pg);
});

const store = () => database.store;

/** A `target` segment a `welcome` journey starts from, deployed and seeded. */
async function deploy(
  condition: Parameters<typeof segment>[0]['condition'],
  options = { seed: true }
) {
  const { env, journey } = makeEnv();
  const target = segment({ id: 'target', condition });
  const flow = workflow({
    id: 'welcome',
    reentry: { mode: 'concurrent' },
    trigger: trigger.enters(target),
  }).email(firstTimeRecovery);
  await deployBundle(env, compileBundle({ segments: [target], workflows: [flow] }), store());
  if (options.seed) await seeded(store());
  return { env, journey };
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await database.pg.query<T>(sql, params)).rows;
}

const members = async () =>
  (
    await rows<{ subject_id: string }>(
      `SELECT subject_id FROM workflow.segment_member WHERE segment = 'target' ORDER BY subject_id`
    )
  ).map((row) => row.subject_id);

const owed = () =>
  rows<{ subject_id: string; occurrence: string }>(
    `SELECT subject_id, occurrence FROM workflow.segment_start ORDER BY subject_id`
  );

const purchase = (userId: string, ts?: number) => ({
  subject: userId,
  event: 'purchase',
  ...(ts === undefined ? {} : { ts }),
  payload: { value: 1, currency: 'USD' },
});

describe('on a write', () => {
  test('an event that makes the condition hold enters the user and starts the journey', async () => {
    const { env, journey } = await deploy(performed(e.purchase, { count: 2 }));
    await ingestEvent(env, purchase('u1'), store());
    expect(await members()).toEqual([]);
    const second = await ingestEvent(env, purchase('u1'), store());
    expect(await members()).toEqual(['u1']);
    expect(second.started).toHaveLength(1);
    expect(journey.created).toHaveLength(1);
    // The start is crossed off once it happened
    expect(await owed()).toEqual([]);
  });

  test('an event the condition does not read evaluates nothing', async () => {
    const { env } = await deploy(performed(e.purchase));
    await ingestEvent(env, purchase('u1'), store());
    await database.pg.query(`DELETE FROM workflow.segment_member`);
    // login is not read by the segment: the membership is not looked at again
    await ingestEvent(env, { subject: 'u1', event: 'login' }, store());
    expect(await members()).toEqual([]);
  });

  test('a profile patch evaluates the segments that read what it patched', async () => {
    const { env, journey } = await deploy(eq(u.subscription_plan, 'pro'));
    await identifyUser(env, 'u1', { subscription_plan: 'free' }, store());
    expect(await members()).toEqual([]);
    await identifyUser(env, 'u1', { subscription_plan: 'pro' }, store());
    expect(await members()).toEqual(['u1']);
    expect(journey.created).toHaveLength(1);
    await identifyUser(env, 'u1', { subscription_plan: null }, store());
    expect(await members()).toEqual([]);
  });

  test('the first write about a user evaluates every segment, so "never did" holds', async () => {
    const { env, journey } = await deploy(not(performed(e.purchase)));
    await ingestEvent(env, { subject: 'u1', event: 'login' }, store());
    expect(await members()).toEqual(['u1']);
    expect(journey.created).toHaveLength(1);
    await ingestEvent(env, purchase('u1'), store());
    expect(await members()).toEqual([]);
  });

  test('a visitor is in no segment', async () => {
    const { env } = await deploy(not(performed(e.purchase)));
    const { subject } = await store().resolveSubject({ visitorId: 'v1' }, 0);
    await ingestEvent(env, { subject, anonymous: true, event: 'login' }, store());
    expect(await members()).toEqual([]);
  });

  test('an erased user is evaluated no more', async () => {
    const { env } = await deploy(performed(e.purchase));
    await ingestEvent(env, purchase('u1'), store());
    expect(await members()).toEqual(['u1']);
    await forgetUser(env, 'u1', store());
    expect(await members()).toEqual([]);
    expect(await rows('SELECT * FROM workflow.segment_subject')).toEqual([]);
  });
});

describe('entries and the starts they owe', () => {
  test('a failed start is retried by the sweep, once', async () => {
    const { env, journey } = await deploy(performed(e.purchase));
    journey.failingCreates = 1;
    const now = Date.now();
    await ingestEvent(env, purchase('u1'), store());
    expect(journey.created).toEqual([]);
    expect(await members()).toEqual(['u1']);
    expect(await owed()).toHaveLength(1);
    // Not before its retry time: the write that owed it tried first
    expect((await sweepSegments(env, store(), now)).started).toEqual([]);
    const later = now + 10 * 60_000;
    expect((await sweepSegments(env, store(), later)).started).toHaveLength(1);
    expect(journey.created).toHaveLength(1);
    expect((await sweepSegments(env, store(), later + 10 * 60_000)).started).toEqual([]);
  });

  test('leaving drops the starts that entry still owed', async () => {
    const { env, journey } = await deploy(eq(u.subscription_plan, 'pro'));
    journey.failingCreates = 1;
    await identifyUser(env, 'u1', { subscription_plan: 'pro' }, store());
    expect(await owed()).toHaveLength(1);
    await identifyUser(env, 'u1', { subscription_plan: 'free' }, store());
    expect(await owed()).toEqual([]);
    await sweepSegments(env, store(), Date.now() + DAY);
    expect(journey.created).toEqual([]);
  });

  test('each entry is its own occurrence: a second entry starts again, an old confirmation cannot cross it off', async () => {
    const { env, journey } = await deploy(eq(u.subscription_plan, 'pro'));
    journey.failingCreates = 1;
    await identifyUser(env, 'u1', { subscription_plan: 'pro' }, store());
    const [first] = await owed();
    await identifyUser(env, 'u1', { subscription_plan: 'free' }, store());
    journey.failingCreates = 1;
    await identifyUser(env, 'u1', { subscription_plan: 'pro' }, store());
    const [second] = await owed();
    expect(second?.occurrence).not.toBe(first?.occurrence);
    // The first entry's start confirms late
    await store().segments.completeStart({
      occurrence: first?.occurrence ?? '',
      workflow: 'welcome',
    });
    expect(await owed()).toEqual([second]);
    await sweepSegments(env, store(), Date.now() + DAY);
    expect(journey.created).toHaveLength(1);
  });
});

describe('by the clock', () => {
  test('a rolling window holds through its last millisecond, and not after', async () => {
    const { env, journey } = await deploy(performed(e.login, { within: '7 days' }));
    const t0 = Date.now() - 30 * DAY;
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: t0 }, store());
    // Evaluated now, the login a month ago is out of the window
    expect(await members()).toEqual([]);
    await ingestEvent(env, { subject: 'u2', event: 'login' }, store());
    expect(await members()).toEqual(['u2']);
    const [state] = await rows<{ recheck_at: Date }>(
      `SELECT recheck_at FROM workflow.segment_state WHERE subject_id = 'u2'`
    );
    const deadline = state?.recheck_at.getTime() ?? 0;
    await sweepSegments(env, store(), deadline - 1);
    expect(await members()).toEqual(['u2']);
    await sweepSegments(env, store(), deadline);
    expect(await members()).toEqual([]);
    expect(await rows(`SELECT * FROM workflow.segment_state`)).toEqual([]);
    expect(journey.created).toHaveLength(1);
  });

  test('inactivity turns true by the clock alone and starts the journey then', async () => {
    const { env, journey } = await deploy(not(performed(e.login, { within: '7 days' })));
    await ingestEvent(env, { subject: 'u1', event: 'login' }, store());
    expect(await members()).toEqual([]);
    const result = await sweepSegments(env, store(), Date.now() + 7 * DAY + 60_000);
    expect(await members()).toEqual(['u1']);
    expect(result.started).toHaveLength(1);
    expect(journey.created).toHaveLength(1);
  });

  test('a sweep that comes late does not start what the user already undid', async () => {
    const { env, journey } = await deploy(not(performed(e.login, { within: '7 days' })));
    const now = Date.now();
    // Dormant by the clock since a minute ago, active again before any sweep noticed
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: now - 7 * DAY + 60_000 }, store());
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: now - 1000 }, store());
    await sweepSegments(env, store(), now + 2 * 60_000);
    expect(await members()).toEqual([]);
    expect(journey.created).toEqual([]);
  });

  test('a long-gone deadline is not replayed: the sweep sees the state now', async () => {
    const { env, journey } = await deploy(performed(e.login, { within: '1 day' }));
    await ingestEvent(env, { subject: 'u1', event: 'login' }, store());
    expect(journey.created).toHaveLength(1);
    await sweepSegments(env, store(), Date.now() + 30 * DAY);
    expect(await members()).toEqual([]);
    expect(journey.created).toHaveLength(1);
  });
});

describe('seeding', () => {
  test('a new segment records who is in it, starting nothing, then goes live', async () => {
    const { env: before } = makeEnv();
    for (let i = 0; i < 300; i++) {
      await ingestEvent(before, purchase(`u${String(i).padStart(3, '0')}`), store());
    }
    const { env, journey } = await deploy(performed(e.purchase), { seed: false });
    let swept = 0;
    for (; swept < 20; swept++) {
      if ((await sweepSegments(env, store(), Date.now(), 0)).finished) break;
    }
    expect(await members()).toHaveLength(300);
    expect(journey.created).toEqual([]);
    expect(await rows(`SELECT * FROM workflow.segment WHERE seeding_since IS NOT NULL`)).toEqual(
      []
    );
    // Live: a new member starts the journey
    await ingestEvent(env, purchase('v1'), store());
    expect(journey.created).toHaveLength(1);
  });

  test('a redeploy with the same condition keeps the seeding where it got to', async () => {
    const { env } = await deploy(performed(e.purchase), { seed: false });
    await database.pg.query(`UPDATE workflow.segment SET seed_cursor = 'm'`);
    await deployBundle(
      env,
      compileBundle({
        segments: [segment({ id: 'target', condition: performed(e.purchase) })],
        workflows: [
          workflow({
            id: 'welcome',
            reentry: { mode: 'concurrent' },
            trigger: trigger.enters(segment({ id: 'target', condition: performed(e.purchase) })),
          }).email(firstTimeRecovery),
        ],
      }),
      store()
    );
    const [row] = await rows<{ seed_cursor: string | null }>(
      `SELECT seed_cursor FROM workflow.segment`
    );
    expect(row?.seed_cursor).toBe('m');
  });
});

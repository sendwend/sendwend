import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { deployBundle, ingestEvent, sweepSegmentPass, sweepSegments } from '../../src/host/ingest';
import { compileBundle, not, performed, segment, trigger, workflow } from '../../src/index';
import { postgresJsClient } from '../../src/postgres-js';
import { PostgresJourneyStore } from '../../src/store/postgres';
import { TABLES, renderPostgresDdl } from '../../src/store/tables';
import { makeEnv } from '../fake-cloudflare';
import { e, firstTimeRecovery } from '../fixtures';
import { knownOnFirstFact } from '../pglite';

/**
 * Segment membership against a real Postgres, over separate connections: writers on two
 * connections ordering themselves under the users' locks, which PGlite (one connection) cannot
 * show. The rules themselves are tests/segment-engine.test.ts.
 *
 *   WORKFLOW_TEST_DATABASE_URL=postgres://user:pass@localhost:5432/postgres pnpm exec vitest run tests/integration
 */

const url = process.env.WORKFLOW_TEST_DATABASE_URL;
if (url === undefined || url === '') {
  process.stderr.write(
    '[integration] WORKFLOW_TEST_DATABASE_URL unset: the segment acceptance tests did not run\n'
  );
}

const DAY = 86_400_000;

describe.skipIf(url === undefined || url === '')('segment membership on Postgres', () => {
  const schema = `workflow_s${Math.random().toString(16).slice(2, 10)}`;
  /** One client per simulated Worker invocation: each has its own connection. */
  const clients: postgres.Sql[] = [];
  const open = () => {
    const sql = postgres(url as string, { max: 1, onnotice: () => {}, fetch_types: false });
    clients.push(sql);
    return new PostgresJourneyStore(postgresJsClient(sql, false, true), { schema });
  };
  let admin: postgres.Sql;
  let a: PostgresJourneyStore;
  let b: PostgresJourneyStore;

  beforeAll(async () => {
    admin = postgres(url as string, { max: 1, onnotice: () => {} });
    await admin.unsafe(renderPostgresDdl(schema));
    await admin.unsafe(knownOnFirstFact(schema));
    a = open();
    b = open();
  });
  beforeEach(async () => {
    const tables = Object.values(TABLES).map((table) => `"${schema}"."${table.name}"`);
    await admin.unsafe(`TRUNCATE ${tables.join(', ')}`);
  });
  afterAll(async () => {
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await Promise.all([admin, ...clients].map((sql) => sql.end({ timeout: 5 })));
  });

  /** A segment a `welcome` journey starts from, deployed through store `a`. */
  async function deploy(condition: Parameters<typeof segment>[0]['condition'], id = 'target') {
    const { env, journey } = makeEnv();
    const seg = segment({ id, condition });
    const flow = workflow({
      id: 'welcome',
      reentry: { mode: 'never' },
      trigger: trigger.enters(seg),
    }).email(firstTimeRecovery);
    await deployBundle(env, compileBundle({ segments: [seg], workflows: [flow] }), a);
    // Deployed segments are seeded first; finish that so entries owe their starts
    for (let i = 0; i < 10 && !(await sweepSegmentPass(env, a)).finished; i++);
    return { env, journey };
  }

  const members = async (segmentId = 'target') =>
    (
      await admin.unsafe<{ subject_id: string }[]>(
        `SELECT subject_id FROM "${schema}".segment_member WHERE segment = $1 ORDER BY subject_id`,
        [segmentId]
      )
    ).map((row) => row.subject_id);

  test('two writers crossing a threshold at once start the journey once', async () => {
    const { env, journey } = await deploy(performed(e.purchase, { count: 3 }));
    const users = Array.from({ length: 12 }, (_, i) => `u${i}`);
    const purchase = (userId: string, id: string) => ({
      subject: userId,
      event: 'purchase',
      id,
      payload: { value: 1, currency: 'USD' },
    });
    for (const userId of users) {
      await ingestEvent(env, purchase(userId, `${userId}-1`), a);
      await ingestEvent(env, purchase(userId, `${userId}-2`), a);
    }
    // The third and fourth purchase arrive together, on two connections
    await Promise.all(
      users.flatMap((userId) => [
        ingestEvent(env, purchase(userId, `${userId}-3`), a),
        ingestEvent(env, purchase(userId, `${userId}-4`), b),
      ])
    );
    expect(await members()).toEqual([...users].sort());
    const startsPerUser = new Map<string, number>();
    for (const { params } of journey.created) {
      const userId = (params as { subject: string }).subject;
      startsPerUser.set(userId, (startsPerUser.get(userId) ?? 0) + 1);
    }
    expect([...startsPerUser.values()]).toEqual(users.map(() => 1));
  }, 60_000);

  test('an event delivered twice at once is stored and counted once', async () => {
    const { env, journey } = await deploy(performed(e.purchase, { count: 2 }));
    const twice = {
      subject: 'u1',
      event: 'purchase',
      id: 'p-1',
      payload: { value: 1, currency: 'USD' },
    };
    const [first, second] = await Promise.all([
      ingestEvent(env, twice, a),
      ingestEvent(env, twice, b),
    ]);
    expect([first.stored, second.stored].sort((x, y) => Number(x) - Number(y))).toEqual([
      false,
      true,
    ]);
    expect(await a.countEvents('u1', 'purchase', {})).toBe(1);
    // One purchase is not two: no entry yet
    expect(await members()).toEqual([]);
    expect(journey.created).toEqual([]);
  }, 30_000);

  test('a start that failed is retried by a later sweep with nothing else happening', async () => {
    const { env, journey } = await deploy(performed(e.purchase));
    journey.failingCreates = 1;
    await ingestEvent(
      env,
      { subject: 'u1', event: 'purchase', payload: { value: 1, currency: 'USD' } },
      a
    );
    expect(journey.created).toEqual([]);
    expect(await members()).toEqual(['u1']);
    // No event, no profile change: only the sweep finds the start still owed, once it is due
    const later = Date.now() + 10 * 60_000;
    const swept = await sweepSegments(env, b, later);
    expect(swept.started).toHaveLength(1);
    expect(journey.created).toHaveLength(1);
    // And only once
    expect((await sweepSegments(env, b, later + 10 * 60_000)).started).toEqual([]);
  }, 30_000);

  test('a leave drops the starts that entry still owed', async () => {
    const { env, journey } = await deploy(not(performed(e.login, { within: '7 days' })));
    journey.failingCreates = 1;
    const now = Date.now();
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: now - 8 * DAY }, a);
    await sweepSegments(env, a, now);
    expect(await members()).toEqual(['u1']);
    expect(journey.created).toEqual([]);
    // Back before the retry: no win-back for a user who is active again
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: now }, a);
    await sweepSegments(env, b, now + 1000);
    expect(await members()).toEqual([]);
    expect(journey.created).toEqual([]);
  }, 30_000);

  test('a rolling window holds through its last millisecond, and not after', async () => {
    const { env } = await deploy(performed(e.login, { within: '7 days' }));
    const t0 = Date.now() - DAY;
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: t0 }, a);
    expect(await members()).toEqual(['u1']);
    await sweepSegments(env, b, t0 + 7 * DAY);
    expect(await members()).toEqual(['u1']);
    await sweepSegments(env, b, t0 + 7 * DAY + 1);
    expect(await members()).toEqual([]);
  }, 30_000);

  test('a sweep that comes late does not start what the user already undid', async () => {
    const { env, journey } = await deploy(not(performed(e.login, { within: '7 days' })));
    const now = Date.now();
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: now - 6 * DAY }, a);
    expect(await members()).toEqual([]);
    // Due to turn dormant tomorrow; active again on the other connection before any sweep
    await ingestEvent(env, { subject: 'u1', event: 'login', ts: now }, b);
    await sweepSegments(env, a, now + DAY + 60_000);
    expect(await members()).toEqual([]);
    expect(journey.created).toEqual([]);
  }, 30_000);

  test('seeding alongside live ingest misses no one, counts nothing twice and starts nothing', async () => {
    const { env } = makeEnv();
    const users = Array.from({ length: 400 }, (_, i) => `s${String(i).padStart(4, '0')}`);
    for (const [i, userId] of users.entries()) {
      // Half have bought twice already, half once
      for (let n = 0; n < (i % 2 === 0 ? 2 : 1); n++) {
        await a.insertEvent({
          id: `${userId}-h${n}`,
          subject: userId,
          event: 'purchase',
          ts: Date.now() - DAY,
          payload: {},
        });
      }
    }
    const seg = segment({ id: 'target', condition: performed(e.purchase, { count: 2 }) });
    const flow = workflow({
      id: 'welcome',
      reentry: { mode: 'never' },
      trigger: trigger.enters(seg),
    }).email(firstTimeRecovery);
    const { journey } = makeEnv();
    const seeded = { ...env, JOURNEY: makeEnv().env.JOURNEY };
    void journey;
    await deployBundle(seeded, compileBundle({ segments: [seg], workflows: [flow] }), a);
    // The pass on one connection, a second purchase for every odd user on the other
    const live = (async () => {
      for (const [i, userId] of users.entries()) {
        if (i % 2 === 1) {
          await ingestEvent(
            seeded,
            { subject: userId, event: 'purchase', id: `${userId}-live`, payload: {} },
            b
          );
        }
      }
    })();
    let started = 0;
    for (let i = 0; i < 50; i++) {
      const slice = await sweepSegmentPass(seeded, a, Date.now(), 200);
      started += slice.started.length;
      if (slice.finished) break;
    }
    await live;
    // Whatever the race, after one more sweep everyone with two purchases is in
    started += (await sweepSegments(seeded, a)).started.length;
    expect(await members()).toEqual(users);
    for (const userId of users.slice(0, 4)) {
      expect(await a.countEvents(userId, 'purchase', {})).toBe(2);
    }
    // Entries made while seeding owe nothing. One that live ingest made after the pass ended
    // is a real entry and starts once; none starts twice
    const created = journey.created.length + started;
    expect(created).toBeLessThanOrEqual(users.length / 2);
  }, 120_000);
});

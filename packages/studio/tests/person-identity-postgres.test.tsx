// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { StatsSource } from '../src/config';
import { postgresStats } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * The engine keys a person by subject, a UUID; the Studio shows and finds them by the app's user
 * id. A visitor nobody signed in as is shown by their subject id.
 */

const ADA = '0190f000-0000-7000-8000-00000000a0a0';
const VISITOR = '0190f000-0000-7000-8000-00000000b0b0';

let db: PgliteStats;
let stats: StatsSource;

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  await db.pg.query(
    `insert into workflow.identity (kind, value, subject_id, created_at)
     values ('user', 'ada', $1, now()), ('anonymous', 'v1', $1, now()), ('anonymous', 'v2', $2, now())`,
    [ADA, VISITOR]
  );
  for (const [subject, email] of [
    [ADA, 'ada@example.com'],
    [VISITOR, 'guest@example.com'],
  ]) {
    await db.pg.query('insert into workflow.profile (subject_id, props) values ($1, $2)', [
      subject,
      JSON.stringify({ email }),
    ]);
  }
  await db.pg.query(
    `insert into workflow.event (id, subject_id, event_id, name, ts, payload)
     values ('0190f000-0000-7000-8000-0000000000e1', $1, 'e1', 'login', now(), '{}')`,
    [ADA]
  );
  stats = postgresStats({
    connectionString: db.connectionString,
    config: defineConfig({ workflows: [] }),
    timeZone: 'UTC',
    keepWarm: false,
  });
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('postgresStats: people by the app’s user id', () => {
  test('the list shows the user id, and a visitor by their subject', async () => {
    const answer = await stats.people?.({ limit: 10, offset: 0 });
    expect(answer?.people.map((p) => p.id).sort()).toEqual(['ada', VISITOR].sort());
  });

  test('a search matches the user id', async () => {
    const answer = await stats.people?.({ limit: 10, offset: 0, search: 'ad' });
    expect(answer?.people.map((p) => p.id)).toEqual(['ada']);
  });

  test('the person page and the timeline are found by the user id', async () => {
    expect((await stats.person?.('ada'))?.id).toBe('ada');
    const timeline = await stats.timeline?.('ada');
    expect(timeline?.some((item) => JSON.stringify(item).includes('login'))).toBe(true);
  });
});

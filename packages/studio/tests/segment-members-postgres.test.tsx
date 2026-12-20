// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { StatsSource } from '../src/config';
import { postgresStats } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * A segment's members as `people` lists them, run for real: narrowed by the segment alone the
 * total is counted on the membership table, and it must stay the count of the people listed —
 * profiles only, as with any other filter.
 */

let db: PgliteStats;
let stats: StatsSource;

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  for (const id of ['a', 'b', 'c', 'd']) {
    await db.pg.query('insert into workflow.profile (subject_id, props) values ($1, $2)', [
      id,
      JSON.stringify({ email: `${id}@example.com` }),
    ]);
  }
  // 'ghost' is a member the engine knows from events alone: no profile, so not a person listed
  for (const id of ['a', 'b', 'c', 'ghost']) {
    await db.pg.query(
      `insert into workflow.segment_member (segment, subject_id, occurrence, ts) values ('vip', $1, $1, now())`,
      [id]
    );
  }
  await db.pg.query(
    `insert into workflow.suppression (subject_id, channel, topic, ts) values ('a', 'email', null, now())`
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

describe("postgresStats: a segment's members", () => {
  test('the total counts the members listed, profiles only', async () => {
    const answer = await stats.people?.({ limit: 2, offset: 0, segment: 'vip' });
    expect(answer?.total).toBe(3);
    expect(answer?.people).toHaveLength(2);
    const rest = await stats.people?.({ limit: 2, offset: 2, segment: 'vip' });
    const listed = [...(answer?.people ?? []), ...(rest?.people ?? [])].map((p) => p.id).sort();
    expect(listed).toEqual(['a', 'b', 'c']);
  });

  test('with a search or an email status too, the total counts that narrower set', async () => {
    const subscribed = await stats.people?.({
      limit: 10,
      offset: 0,
      segment: 'vip',
      emailStatus: 'subscribed',
    });
    expect(subscribed?.total).toBe(2);
    const searched = await stats.people?.({ limit: 10, offset: 0, segment: 'vip', search: 'c@' });
    expect(searched?.total).toBe(1);
    expect(searched?.people.map((p) => p.id)).toEqual(['c']);
  });

  test('profiles(): the count and the page agree', async () => {
    const answer = await stats.profiles?.('vip', { limit: 10, offset: 0 });
    expect(answer?.total).toBe(4);
    expect(answer?.profiles).toHaveLength(4);
  });
});

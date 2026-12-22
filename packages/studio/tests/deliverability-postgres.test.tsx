// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { StatsSource } from '../src/config';
import { postgresStats } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * Home's Deliverability numbers on Postgres: email sent, delivered and unsubscribed by the day it
 * was sent, and the opt-outs of all email as a running stock. Bounces and complaints are not the
 * engine's to know: null, for the provider to fill in.
 */

function uuidv7(ms: number): string {
  const time = ms.toString(16).padStart(12, '0');
  const random = crypto.randomUUID().replaceAll('-', '');
  const hex = `${time}7${random.slice(13, 16)}8${random.slice(17, 32)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const DAY1 = '2026-12-01T10:00:00.000Z';
const DAY2 = '2026-12-02T10:00:00.000Z';

/** subject, channel, sent, delivered, unsubscribed, undelivered reason */
const COPIES: [string, string, string, boolean, boolean, string | null][] = [
  ['a', 'email', DAY1, true, false, null],
  ['b', 'email', DAY1, true, true, null],
  ['c', 'email', DAY1, false, false, 'Refused400'],
  // A skip is not a send
  ['d', 'email', DAY1, false, false, 'opted_out'],
  // Not email
  ['e', 'push_ios', DAY1, true, false, null],
  ['f', 'email', DAY2, true, false, null],
  // Taken by the provider, then reported as bounced
  ['h', 'email', DAY2, true, false, 'bounced'],
];

let db: PgliteStats;
let stats: StatsSource;

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  for (const [index, [subject, channel, at, delivered, unsubscribed, reason]] of COPIES.entries()) {
    await db.pg.query(
      `insert into workflow.message (id, idempotency_key, workflow, instance_id, node_id, template,
         channel, subject_id, topic, sent_at, delivered_at, undelivered_reason, unsubscribed_at)
       values ($1, $2, 'w', $3, 'n1', 't', $4, $5, null, $6, $7, $8, $9)`,
      [
        uuidv7(Date.parse(at)),
        `k${index}`,
        `i_${subject}`,
        channel,
        subject,
        at,
        delivered ? at : null,
        reason,
        unsubscribed ? at : null,
      ]
    );
  }
  // Opted out of all email: one long before, one on day 2; a topic opt-out is no suppression
  for (const [subject, topic, ts] of [
    ['old', null, '2026-01-01T00:00:00.000Z'],
    ['b', null, DAY2],
    ['h', null, DAY2],
    ['g', 'offers', DAY2],
  ] as const) {
    await db.pg.query(
      'insert into workflow.suppression (subject_id, channel, topic, ts) values ($1, $2, $3, $4)',
      [subject, 'email', topic, ts]
    );
  }
  stats = postgresStats({
    connectionString: db.connectionString,
    config: defineConfig({ workflows: [] }),
    timeZone: 'UTC',
  });
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('postgresStats: deliverability', () => {
  test('email only, skips left out, counted on the day it was sent', async () => {
    const report = await stats.deliverability?.({ from: '2026-12-01', to: '2026-12-03' });
    expect(report?.totals).toEqual({
      sent: 5,
      delivered: 4,
      unsubscribed: 1,
      bouncedHard: null,
      bouncedSoft: null,
      complained: null,
      suppressed: 3,
      // The provider's list has h's address too
      suppressedBounced: 1,
    });
    expect(
      report?.days.map(({ date, sent, delivered, suppressed }) => [
        date,
        sent,
        delivered,
        suppressed,
      ])
    ).toEqual([
      ['2026-12-01', 3, 2, 1],
      ['2026-12-02', 2, 2, 3],
      ['2026-12-03', 0, 0, 3],
    ]);
  });
});

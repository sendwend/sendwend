// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { StatsSource } from '../src/config';
import { postgresStats, withSkips } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * Steps that reached a person and sent them nothing (no device for a push, an opt-out), as the
 * engine records them: a message row never sent, under `no_device` or `opted_out`. They are
 * skips, counted apart, and never one more message sent.
 */

const AT = new Date();

/** A UUIDv7 at `ms`, as the table's check wants: the time first, then version 7 and the variant. */
function uuidv7(ms: number): string {
  const time = ms.toString(16).padStart(12, '0');
  const random = crypto.randomUUID().replaceAll('-', '');
  const hex = `${time}7${random.slice(13, 16)}8${random.slice(17, 32)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const DAY = AT.toISOString().slice(0, 10);

/** subject, node, template, channel, delivered, undelivered reason */
const MESSAGES: [string, string, string, string, boolean, string | null][] = [
  // A push that reached three people: two with an iPhone, one with no device
  ['s_a', 'n1', 'ping', 'push_ios', true, null],
  ['s_b', 'n1', 'ping', 'push_ios', true, null],
  ['s_c', 'n1', 'ping', 'push', false, 'no_device'],
  // An email: one sent, one opted out
  ['s_d', 'n2', 'offer', 'email', true, null],
  ['s_e', 'n2', 'offer', 'email', false, 'opted_out'],
  // A push nobody had a device for
  ['s_f', 'n3', 'nudge', 'push', false, 'no_device'],
  // A dead token is a copy that was sent, not a skip
  ['s_g', 'n4', 'late', 'push_android', false, 'Unregistered'],
];

let db: PgliteStats;
let stats: StatsSource;

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  for (const [index, [subject, node, template, channel, delivered, reason]] of MESSAGES.entries()) {
    await db.pg.query(
      `insert into workflow.message (id, idempotency_key, workflow, instance_id, node_id, template,
         channel, subject_id, topic, sent_at, delivered_at, device_delivered_at, undelivered_reason)
       values ($10, $1, 'w', $2, $3, $4, $5, $6, null, $7, $8, $8, $9)`,
      [
        `${subject}:${node}:${index}`,
        `i_${subject}`,
        node,
        template,
        channel,
        subject,
        AT,
        delivered ? AT : null,
        reason,
        uuidv7(AT.getTime()),
      ]
    );
  }
  for (const subject of ['s_a', 's_c', 's_f']) {
    await db.pg.query('insert into workflow.profile (subject_id, props) values ($1, $2)', [
      subject,
      '{}',
    ]);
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

const range = { from: DAY, to: DAY };

describe('postgresStats: skipped steps', () => {
  test('the message table counts skips apart, per send site, and never as sent', async () => {
    const rows = await stats.messages?.('w', range);
    expect(
      rows?.map(({ nodeId, channel, sent, delivered, skipped }) => ({
        nodeId,
        channel,
        sent,
        delivered,
        skipped,
      }))
    ).toEqual([
      {
        nodeId: 'n1',
        channel: 'push_ios',
        sent: 2,
        delivered: 2,
        skipped: { noDevice: 1, optedOut: 0, reached: 3 },
      },
      {
        nodeId: 'n2',
        channel: 'email',
        sent: 1,
        delivered: 1,
        skipped: { noDevice: 0, optedOut: 1, reached: 2 },
      },
      // Nothing landed on any platform: the row stands for the push itself
      {
        nodeId: 'n3',
        channel: 'push',
        sent: 0,
        delivered: 0,
        skipped: { noDevice: 1, optedOut: 0, reached: 1 },
      },
      { nodeId: 'n4', channel: 'push_android', sent: 1, delivered: 0, skipped: undefined },
    ]);
  });

  test('a channel filter of one platform leaves the skips out', async () => {
    const rows = await stats.messages?.('w', { ...range, channel: 'push_ios' });
    expect(rows?.map(({ nodeId, sent, skipped }) => ({ nodeId, sent, skipped }))).toEqual([
      { nodeId: 'n1', sent: 2, skipped: undefined },
    ]);
  });

  test('the workflow chart counts the copies sent, not the skips', async () => {
    const points = await stats.metrics?.('w', { ...range, granularity: 'day' });
    expect(points?.reduce((sum, point) => sum + point.sent, 0)).toBe(4);
  });

  test("a person's skips are not messages sent; one with only a missing device is unreachable", async () => {
    const page = await stats.people?.({ limit: 10, offset: 0 });
    const byId = new Map(page?.people.map((person) => [person.id, person.messages]));
    expect(byId.get('s_a')).toMatchObject({ sent: 1, undelivered: 0, noDevice: 0 });
    expect(byId.get('s_c')).toMatchObject({ sent: 0, undelivered: 0, noDevice: 1 });
  });

  test('the timeline shows a skip as skipped, with its reason', async () => {
    const items = await stats.timeline?.('s_c');
    expect(items?.find((item) => item.kind === 'message')).toMatchObject({
      status: 'skipped',
      reason: 'no_device',
      channel: 'push',
    });
  });

  test('performance counts the copies sent alone', async () => {
    const report = await stats.performance?.(range);
    expect(report?.totals.messages).toBe(4);
    expect(report?.totals.undelivered).toBe(1);
  });
});

describe('withSkips', () => {
  const copy = (nodeId: string, channel: 'push_ios' | 'push_android' | 'push', sent: number) => ({
    nodeId,
    template: 't',
    channel,
    sent,
    delivered: sent,
    opened: 0,
    clicked: 0,
    unsubscribed: 0,
  });
  test('puts a site’s skips on its first channel that sent, once', () => {
    const rows = withSkips(
      [copy('n1', 'push', 0), copy('n1', 'push_android', 3), copy('n1', 'push_ios', 2)],
      [{ nodeId: 'n1', template: 't', noDevice: 4, optedOut: 0, reached: 9 }]
    );
    expect(rows.map((row) => [row.channel, row.skipped?.noDevice])).toEqual([
      ['push_android', 4],
      ['push_ios', undefined],
    ]);
  });
});

// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type EmailSubscriptionStatus,
  type Person,
  type StatsSource,
  emailSubscriptionStatus,
} from '../src/config';
import { postgresStats } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * The People page's unsubscribe filter, run for real: `postgresStats` over an embedded Postgres
 * holding the engine's schema, seeded with every case the status separates.
 */

const IMPORTED_AT = Date.parse('2023-04-05T06:07:08.000Z');

/** user id → profile props, opt-outs (channel, topic), and the status it must read as. */
const CASES: Record<
  string,
  {
    props: Record<string, unknown>;
    optOuts?: [channel: string, topic: string | null][];
    status: EmailSubscriptionStatus;
  }
> = {
  // Unsubscribed: Sendwend holds the opt-out of all email, with or without an address
  u_unsub: {
    props: { email: 'a@example.com' },
    optOuts: [['email', null]],
    status: 'unsubscribed',
  },
  u_unsub_no_email: { props: {}, optOuts: [['email', null]], status: 'unsubscribed' },
  u_unsub_imported: {
    props: { email: 'c@example.com' },
    optOuts: [
      ['email', null],
      ['email', 'marketing'],
    ],
    status: 'unsubscribed',
  },
  // Subscribed: no opt-out of all email, and an address the engine would send to
  u_sub: { props: { email: 'd@example.com' }, status: 'subscribed' },
  u_sub_push_off: {
    props: { email: 'f@example.com' },
    optOuts: [['push', null]],
    status: 'subscribed',
  },
  u_topic_only: {
    props: { email: 'h@example.com' },
    optOuts: [['email', 'marketing']],
    status: 'subscribed',
  },
  // Unknown: no opt-out and no usable address
  u_no_email: { props: { name: 'No Email' }, status: 'unknown' },
  u_empty_email: { props: { email: '' }, status: 'unknown' },
  u_null_email: { props: { email: null }, status: 'unknown' },
  u_number_email: { props: { email: 42 }, status: 'unknown' },
  u_no_email_topic: {
    props: {},
    optOuts: [['email', 'marketing']],
    status: 'unknown',
  },
};

let db: PgliteStats;
let stats: StatsSource;

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  for (const [id, { props, optOuts = [] }] of Object.entries(CASES)) {
    await db.pg.query('insert into workflow.profile (subject_id, props) values ($1, $2)', [
      id,
      JSON.stringify(props),
    ]);
    for (const [channel, topic] of optOuts) {
      await db.pg.query(
        'insert into workflow.suppression (subject_id, channel, topic, ts) values ($1, $2, $3, $4)',
        [id, channel, topic, new Date(IMPORTED_AT)]
      );
    }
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

const page = async (emailStatus?: EmailSubscriptionStatus) => {
  const answer = await stats.people?.({
    limit: 100,
    offset: 0,
    ...(emailStatus ? { emailStatus } : {}),
  });
  if (answer === undefined) throw new Error('postgresStats has no people');
  return answer;
};
const ids = (people: Person[]) => people.map(({ id }) => id).sort();
const expected = (status: EmailSubscriptionStatus) =>
  Object.entries(CASES)
    .filter(([, value]) => value.status === status)
    .map(([id]) => id)
    .sort();

describe('postgresStats: the People unsubscribe filter', () => {
  test('All: everyone, each with the status the rule gives', async () => {
    const all = await page();
    expect(all.total).toBe(Object.keys(CASES).length);
    for (const person of all.people) {
      expect(person.emailSubscription?.status).toBe(CASES[person.id]?.status);
    }
  });

  test.each(['unsubscribed', 'subscribed', 'unknown'] as const)(
    '%s: exactly those people, counted in the total',
    async (status) => {
      const answer = await page(status);
      expect(ids(answer.people)).toEqual(expected(status));
      expect(answer.total).toBe(expected(status).length);
    }
  );

  test('the three statuses split everyone, and unknown is never counted as subscribed', async () => {
    const [unsubscribed, subscribed, unknown, all] = await Promise.all([
      page('unsubscribed'),
      page('subscribed'),
      page('unknown'),
      page(),
    ]);
    expect(unsubscribed.total + subscribed.total + unknown.total).toBe(all.total);
    const subscribedIds = new Set(ids(subscribed.people));
    for (const id of ids(unknown.people)) expect(subscribedIds.has(id)).toBe(false);
    // A profile with no address is not subscribed, opt-out or not
    expect(subscribedIds.has('u_no_email')).toBe(false);
    expect(subscribedIds.has('u_no_email_topic')).toBe(false);
  });

  test('pages and counts stay right under the filter', async () => {
    const first = await stats.people?.({ limit: 2, offset: 0, emailStatus: 'unknown' });
    const second = await stats.people?.({ limit: 2, offset: 2, emailStatus: 'unknown' });
    expect(first?.total).toBe(expected('unknown').length);
    expect(first?.people).toHaveLength(2);
    expect(second?.people).toHaveLength(2);
    expect(new Set([...ids(first?.people ?? []), ...ids(second?.people ?? [])]).size).toBe(4);
  });

  test('the filter combines with search', async () => {
    const answer = await stats.people?.({
      limit: 10,
      offset: 0,
      search: 'c@example',
      emailStatus: 'unsubscribed',
    });
    expect(ids(answer?.people ?? [])).toEqual(['u_unsub_imported']);
    const none = await stats.people?.({
      limit: 10,
      offset: 0,
      search: 'c@example',
      emailStatus: 'subscribed',
    });
    expect(none?.total).toBe(0);
  });

  test('SQL and emailSubscriptionStatus agree on every profile', async () => {
    const all = await page();
    for (const person of all.people) {
      const { props, optOuts = [] } = CASES[person.id] ?? { props: {} };
      const rule = emailSubscriptionStatus({
        optedOut: optOuts.some(([channel, topic]) => channel === 'email' && topic === null),
        email: props.email,
      });
      expect(person.emailSubscription?.status).toBe(rule);
    }
  });

  test('a person carries the opt-out time, and nothing else from the profile', async () => {
    const imported = await stats.person?.('u_unsub_imported');
    expect(imported?.emailSubscription).toEqual({
      status: 'unsubscribed',
      since: new Date(IMPORTED_AT).toISOString(),
    });
    expect(imported?.optedOut).toEqual(expect.arrayContaining(['email', 'marketing']));
    const subscribed = await stats.person?.('u_sub');
    expect(subscribed?.emailSubscription).toEqual({ status: 'subscribed' });
    const noEmail = await stats.person?.('u_no_email');
    expect(noEmail?.emailSubscription).toEqual({ status: 'unknown' });
  });

  test('a filter value that is not a status is refused, not read as everyone', async () => {
    await expect(
      stats.people?.({ limit: 10, offset: 0, emailStatus: 'Subscribed' as never })
    ).rejects.toThrow(/emailStatus must be one of/);
  });
});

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
  // Unsubscribed in Sendwend: the opt-out decides, whatever the profile says
  u_unsub: {
    props: { email: 'a@example.com' },
    optOuts: [['email', null]],
    status: 'unsubscribed',
  },
  u_unsub_flag_false: {
    props: { email: 'b@example.com', unsubscribed: false },
    optOuts: [['email', null]],
    status: 'unsubscribed',
  },
  u_unsub_imported: {
    props: { email: 'c@example.com', unsubscribed: true },
    optOuts: [
      ['email', null],
      ['email', 'marketing'],
    ],
    status: 'unsubscribed',
  },
  // Subscribed: no opt-out, an address, and the profile says unsubscribed: false
  u_sub: { props: { email: 'd@example.com', unsubscribed: false }, status: 'subscribed' },
  u_sub_string: {
    props: { email: 'e@example.com', unsubscribed: ' FALSE ' },
    status: 'subscribed',
  },
  u_sub_push_off: {
    props: { email: 'f@example.com', unsubscribed: false },
    optOuts: [['push', null]],
    status: 'subscribed',
  },
  // Unknown: no opt-out, but nothing says subscribed
  u_plain: { props: { email: 'g@example.com' }, status: 'unknown' },
  u_topic_only: {
    props: { email: 'h@example.com' },
    optOuts: [['email', 'marketing']],
    status: 'unknown',
  },
  u_conflict: { props: { email: 'i@example.com', unsubscribed: true }, status: 'unknown' },
  u_no_email: { props: { unsubscribed: false }, status: 'unknown' },
  u_empty_email: { props: { email: '', unsubscribed: false }, status: 'unknown' },
  u_odd_flag: { props: { email: 'j@example.com', unsubscribed: 0 }, status: 'unknown' },
  u_null_flag: { props: { email: 'k@example.com', unsubscribed: null }, status: 'unknown' },
};

let db: PgliteStats;
let stats: StatsSource;

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  for (const [id, { props, optOuts = [] }] of Object.entries(CASES)) {
    await db.pg.query('insert into workflow.profile (user_id, props) values ($1, $2)', [
      id,
      JSON.stringify(props),
    ]);
    for (const [channel, topic] of optOuts) {
      await db.pg.query(
        'insert into workflow.suppression (user_id, channel, topic, ts) values ($1, $2, $3, $4)',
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
    // A profile with no opt-out and no word on its status is not subscribed
    expect(subscribedIds.has('u_plain')).toBe(false);
    expect(subscribedIds.has('u_topic_only')).toBe(false);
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
        profileFlag: props.unsubscribed,
      });
      expect(person.emailSubscription?.status).toBe(rule);
    }
  });

  test('a person carries the opt-out time and the profile flag', async () => {
    const imported = await stats.person?.('u_unsub_imported');
    expect(imported?.emailSubscription).toEqual({
      status: 'unsubscribed',
      since: new Date(IMPORTED_AT).toISOString(),
      profileFlag: true,
    });
    expect(imported?.optedOut).toEqual(expect.arrayContaining(['email', 'marketing']));
    const conflict = await stats.person?.('u_conflict');
    expect(conflict?.emailSubscription).toEqual({ status: 'unknown', profileFlag: true });
    const plain = await stats.person?.('u_plain');
    expect(plain?.emailSubscription).toEqual({ status: 'unknown' });
  });

  test('a filter value that is not a status is refused, not read as everyone', async () => {
    await expect(
      stats.people?.({ limit: 10, offset: 0, emailStatus: 'Subscribed' as never })
    ).rejects.toThrow(/emailStatus must be one of/);
  });
});

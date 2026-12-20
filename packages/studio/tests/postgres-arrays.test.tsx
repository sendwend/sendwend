// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { StatsSource } from '../src/config';
import { postgresStats } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * `postgresStats` opens its pool with `fetch_types: false`, and the `postgres` peer range takes
 * 3.x, which then returns every array column as Postgres's text literal (`{email,"a,b"}`). The
 * People list read the opt-outs as an array and crashed once anyone had an opt-out. Each driver
 * behaviour is run here, with and without opt-outs on record.
 */

const AT = new Date('2024-01-02T03:04:05.000Z');

describe.each(['parsed', 'text'] as const)(
  'postgresStats with arrays %s by the driver',
  (arrays) => {
    let db: PgliteStats;
    let stats: StatsSource;

    beforeAll(async () => {
      db = await pgliteStatsDatabase('workflow', { arrays });
      const people: [string, Record<string, unknown>, [string, string | null][]][] = [
        ['u_none', { email: 'none@example.com' }, []],
        ['u_all', { email: 'all@example.com' }, [['email', null]]],
        [
          'u_many',
          { email: 'many@example.com' },
          [
            ['email', null],
            ['email', 'a,b'],
            ['push', 'say "hi"'],
          ],
        ],
      ];
      for (const [id, props, optOuts] of people) {
        await db.pg.query('insert into workflow.profile (subject_id, props) values ($1, $2)', [
          id,
          JSON.stringify(props),
        ]);
        for (const [channel, topic] of optOuts) {
          await db.pg.query(
            'insert into workflow.suppression (subject_id, channel, topic, ts) values ($1, $2, $3, $4)',
            [id, channel, topic, AT]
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

    test('the People list gives each opt-out list as an array, empty when there is none', async () => {
      const answer = await stats.people?.({ limit: 10, offset: 0 });
      const byId = Object.fromEntries((answer?.people ?? []).map((p) => [p.id, p.optedOut]));
      expect(byId).toEqual({
        u_none: [],
        u_all: ['email'],
        u_many: ['email', 'a,b', 'say "hi"'],
      });
    });

    test('the person page and the unsubscribed filter read the same lists', async () => {
      expect((await stats.person?.('u_many'))?.optedOut).toEqual(['email', 'a,b', 'say "hi"']);
      expect((await stats.person?.('u_none'))?.optedOut).toEqual([]);
      const unsubscribed = await stats.people?.({
        limit: 10,
        offset: 0,
        emailStatus: 'unsubscribed',
      });
      for (const person of unsubscribed?.people ?? [])
        expect(Array.isArray(person.optedOut)).toBe(true);
      expect(unsubscribed?.total).toBe(2);
    });

    test('search gives the texts it searched as arrays', async () => {
      await db.pg.query(
        "insert into workflow.segment (id, condition, hash) values ($1, '{}', 'h')",
        ['vip']
      );
      const answer = await stats.search?.('segments', 'vi');
      expect(answer?.matched).toEqual(['vip']);
      expect(answer?.searched).toEqual({ vip: ['vip'] });
    });
  }
);

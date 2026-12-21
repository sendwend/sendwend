import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { PostgresJourneyStore, UserErasedError } from '../src/store/index';
import { pgliteClient } from './pglite';

/**
 * `upgrade/16.0.sql` run on the 15.0 tables with data in them: the 16.0 store then finds its
 * schema as it expects it, and every person where they were.
 */
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const UPGRADE = read('../upgrade/16.0.sql');

let pg: PGlite;
let store: PostgresJourneyStore;
beforeEach(async () => {
  pg = await PGlite.create();
  await pg.exec(read('./fixtures/ddl-15.sql'));
  await pg.exec(read('./fixtures/data-15.sql'));
  store = new PostgresJourneyStore(pgliteClient(pg));
}, 30_000);
afterEach(async () => {
  await pg.close();
});

describe('upgrading from 15.x', () => {
  test('leaves the schema 16.0 checks for, and everyone where they were', async () => {
    await pg.exec(UPGRADE);

    // The 16.0 tables, all there; `message_content` came in 16.2, and the host's own migration
    // (the regenerated drizzle file) creates it
    expect(await store.checkSchema()).toEqual(['table "workflow"."message_content" is missing']);
    const user = await store.findSubject({ userId: 'u1' });
    expect(user).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
    expect(await store.userIdOf(user ?? '')).toBe('u1');
    expect(await store.getProfile(user ?? '')).toEqual({ name: 'Ada' });
    expect(await store.countEvents(user ?? '', 'login', {})).toBe(1);
    // The visitor who signed in names the user, and what they did is the user's
    expect(await store.findSubject({ visitorId: 'v2' })).toBe(user);
    expect(await store.countEvents(user ?? '', 'browse', {})).toBe(1);
    expect(await store.isSuppressed(user ?? '', 'email')).toBe(true);
    expect(await store.listDevices(user ?? '')).toEqual([{ token: 't1', platform: 'ios' }]);
    // The one who never did is anonymous, with their own
    const visitor = await store.resolveSubject({ visitorId: 'v1' }, Date.now());
    expect(visitor.anonymous).toBe(true);
    expect(visitor.subject).not.toBe(user);
    expect(await store.getProfile(visitor.subject)).toEqual({ name: 'Guest' });
    expect(await store.listDevices(visitor.subject)).toEqual([{ token: 't2', platform: 'ios' }]);
    // The erased user stays erased
    const gone = await store.findSubject({ userId: 'gone' });
    expect(await store.erasureState(gone ?? '')).toBe('erased');
    await expect(store.resolveSubject({ userId: 'gone', visitorId: 'v9' }, 1)).rejects.toThrow(
      UserErasedError
    );
    // A device held by nobody has an anonymous owner of its own
    const owners = await pg.query<{ kind: string }>(
      `SELECT s.kind FROM workflow.device d JOIN workflow.subject s ON s.id = d.subject_id
       WHERE d.token = 't3'`
    );
    expect(owners.rows).toEqual([{ kind: 'anonymous' }]);
    // The seed in progress starts its pass again
    const seeding = await pg.query<{ seed_cursor: string | null }>(
      `SELECT seed_cursor FROM workflow.segment`
    );
    expect(seeding.rows).toEqual([{ seed_cursor: null }]);
    // Sign-in still merges: the anonymous visitor into the known user
    const merged = await store.resolveSubject({ userId: 'u1', visitorId: 'v1' }, Date.now());
    expect(merged.subject).toBe(user);
    expect(merged.merge?.from).toBe(visitor.subject);
  });

  test("a signed-in visitor forgotten by their visitor id keeps their own tombstone, not the user's", async () => {
    // 15.x let a visitor id be forgotten after sign-in: the erasure was the visitor's alone
    await pg.exec(`
      SET search_path TO workflow;
      INSERT INTO visitor VALUES ('v3', 'u1', '2024-03-02', '2024-03-02'), ('v4', 'u1', '2024-03-03', '2024-03-03');
      INSERT INTO erasure VALUES ('visitor:v3', '2024-03-04', '2024-03-04'), ('visitor:v4', '2024-03-05', NULL);
      INSERT INTO event VALUES ('01890000-0000-7000-8000-000000000009','e9','visitor:v4','browse','2024-03-03','{}');
      RESET search_path;`);

    await pg.exec(UPGRADE);

    const user = (await store.findSubject({ userId: 'u1' })) ?? '';
    expect(await store.erasureState(user)).toBe('none');
    expect(await store.getProfile(user)).toEqual({ name: 'Ada' });
    for (const [visitorId, state] of [
      ['v3', 'erased'],
      ['v4', 'erasing'],
    ] as const) {
      const subject = (await store.findSubject({ visitorId })) ?? '';
      expect(subject).not.toBe(user);
      expect(await store.erasureState(subject)).toBe(state);
    }
    expect(await store.pendingErasures()).toEqual([await store.findSubject({ visitorId: 'v4' })]);
  });

  test('several visitors who signed in as a user known from nothing else', async () => {
    await pg.exec(`
      INSERT INTO workflow.visitor VALUES
        ('v5', 'u9', '2024-05-01', '2024-05-01'), ('v6', 'u9', '2024-05-02', '2024-05-02');`);

    await pg.exec(UPGRADE);

    const user = await store.findSubject({ userId: 'u9' });
    expect(user).toBeDefined();
    expect(await store.findSubject({ visitorId: 'v5' })).toBe(user);
    expect(await store.findSubject({ visitorId: 'v6' })).toBe(user);
  });

  test('refuses while a journey is running, and changes nothing', async () => {
    await pg.exec(`UPDATE workflow.entry SET status = 'running' WHERE instance_id = 'i1'`);

    await expect(pg.exec(UPGRADE)).rejects.toThrow(/1 journey\(s\) still running/);

    await pg.exec('ROLLBACK');
    const tables = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'workflow' AND tablename = 'visitor'`
    );
    expect(tables.rows).toEqual([{ n: 1 }]);
  });

  test('refuses a schema already upgraded', async () => {
    await pg.exec(UPGRADE);
    await expect(pg.exec(UPGRADE)).rejects.toThrow(/already upgraded/);
  });
});

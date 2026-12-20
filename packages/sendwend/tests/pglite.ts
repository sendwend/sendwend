import { PGlite } from '@electric-sql/pglite';
import { type JourneyStore, PostgresJourneyStore, type SqlClientLike } from '../src/store/index';
import { TABLES, renderPostgresDdl } from '../src/store/tables';

/**
 * The one store the suite runs on: Postgres, embedded (PGlite). A file creates one database in
 * `beforeAll` (a cold start takes a second or two — the 30 s timeout is for that), builds stores
 * over it as it likes, and closes it in `afterAll`. Transactions nest the way the stores expect:
 * `transaction` on the top-level client opens a real one; a client built over an open
 * transaction runs the callback on it.
 */

type Queryable = Pick<PGlite, 'query'> & Partial<Pick<PGlite, 'transaction'>>;

/** A `SqlClientLike` over a PGlite database (or an open PGlite transaction). */
export function pgliteClient(db: Queryable): SqlClientLike {
  return {
    query: async <T>(text: string, params: readonly unknown[] = []) =>
      (await db.query<T>(text, [...params])).rows,
    transaction: (fn) =>
      db.transaction === undefined
        ? fn(pgliteClient(db))
        : db.transaction((tx) => fn(pgliteClient({ query: tx.query.bind(tx) }))),
  };
}

export interface PgliteDatabase {
  pg: PGlite;
  client: SqlClientLike;
  /** The store over the whole engine schema (`workflow`), migrated. */
  store: PostgresJourneyStore;
  /** Another store over the same database (another connection, in the stores' terms). */
  storeIn(schema?: string): PostgresJourneyStore;
  close(): Promise<void>;
}

/**
 * A test that writes facts under a plain id (`'u1'`) means a user the app named: the host would
 * have resolved that id to a subject first. Triggers make that subject, of the same id, on the
 * first fact written about it, so store-level tests read as before the identity model. A UUID is
 * a subject the store gave out, and is left alone.
 */
export function knownOnFirstFact(schema: string): string {
  const q = (name: string) => `"${schema}"."${name}"`;
  const fn = q('known_on_first_fact');
  return `
    CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.subject_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-' THEN
        INSERT INTO ${q('subject')} (id, kind, created_at, seen_at)
        VALUES (NEW.subject_id, 'user', now(), now()) ON CONFLICT DO NOTHING;
        INSERT INTO ${q('identity')} (kind, value, subject_id, created_at)
        VALUES ('user', NEW.subject_id, NEW.subject_id, now()) ON CONFLICT DO NOTHING;
      END IF;
      RETURN NEW;
    END $$;
    ${['event', 'profile', 'device', 'suppression', 'entry']
      .map(
        (table) =>
          `CREATE TRIGGER known_on_first_fact BEFORE INSERT ON ${q(table)} FOR EACH ROW EXECUTE FUNCTION ${fn}();`
      )
      .join('\n')}`;
}

/** Where each store `pgliteDatabase` built lives, for the helpers below. */
const databases = new WeakMap<object, { client: SqlClientLike; schema: string }>();

/** A fresh, migrated PGlite database; `schema` other than `workflow` is created too. */
export async function pgliteDatabase(options: { schema?: string } = {}): Promise<PgliteDatabase> {
  const pg = await PGlite.create();
  const schema = options.schema ?? 'workflow';
  await pg.exec(renderPostgresDdl(schema));
  await pg.exec(knownOnFirstFact(schema));
  const client = pgliteClient(pg);
  const storeIn = (name = schema) => {
    const store = new PostgresJourneyStore(
      client,
      name === 'workflow' ? undefined : { schema: name }
    );
    databases.set(store, { client, schema: name });
    return store;
  };
  return { pg, client, store: storeIn(), storeIn, close: () => pg.close() };
}

/** Empty every engine table in `schema` (one statement, so foreign keys are no concern): a clean slate between tests without another cold start. */
export async function truncateAll(pg: Pick<PGlite, 'exec'>, schema = 'workflow'): Promise<void> {
  const tables = Object.values(TABLES).map((table) => `"${schema}"."${table.name}"`);
  await pg.exec(`TRUNCATE ${tables.join(', ')}`);
}

/**
 * Seed every deployed segment to the end, as the sweep after a deploy does. A test about entering
 * a segment deploys, calls this, and then moves its user in: the user was not in the segment when
 * it was seeded, so the entry starts its journeys. Users seeded ahead (`seedUsers`) that have no
 * facts yet are users who arrive later: the seeding passes them over.
 */
export async function seeded(store: Pick<JourneyStore, 'segments'>): Promise<void> {
  const db = databases.get(store);
  const later =
    db === undefined
      ? []
      : await db.client.query<{ id: string; kind: string }>(
          `DELETE FROM "${db.schema}"."subject" s
           WHERE NOT EXISTS (SELECT 1 FROM "${db.schema}"."profile" p WHERE p.subject_id = s.id)
             AND NOT EXISTS (SELECT 1 FROM "${db.schema}"."event" e WHERE e.subject_id = s.id)
             AND NOT EXISTS (SELECT 1 FROM "${db.schema}"."device" d WHERE d.subject_id = s.id)
           RETURNING id, kind`
        );
  while ((await store.segments.seed(Date.now())) !== undefined);
  for (const { id, kind } of later) {
    await db?.client.query(
      `INSERT INTO "${db.schema}"."subject" (id, kind, created_at, seen_at) VALUES ($1, $2, now(), now())`,
      [id, kind]
    );
  }
}

/**
 * Users the tests name by their app id, each the subject of the same id: a store-level test can
 * then read and write under `'u1'` and find the user there, and a host-level one resolves the
 * user id `'u1'` to it. Real subjects are UUIDs the store gives out (see identity tests).
 */
/** The user ids the suite names most: `u1`..`u9`, `a`, `b`. */
export const TEST_USERS = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'a', 'b'];

export async function seedUsers(
  client: SqlClientLike,
  ids: readonly string[] = TEST_USERS,
  schema = 'workflow'
): Promise<void> {
  for (const id of ids) {
    await client.query(
      `INSERT INTO "${schema}"."subject" (id, kind, created_at, seen_at) VALUES ($1, 'user', now(), now())
       ON CONFLICT DO NOTHING`,
      [id]
    );
    await client.query(
      `INSERT INTO "${schema}"."identity" (kind, value, subject_id, created_at) VALUES ('user', $1, $1, now())
       ON CONFLICT DO NOTHING`,
      [id]
    );
  }
}

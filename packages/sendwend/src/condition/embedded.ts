import type { PGlite as PGliteClass } from '@electric-sql/pglite';
import type { PushDevice } from '../engine/ports';
import type { ChannelIR, ConditionIR, ScalarIR } from '../ir';
import { uuidv7 } from '../store/sql';
import { DEFAULT_SCHEMA, TABLES, renderPostgresDdl } from '../store/tables';
import { type HoldsQuestion, holdsStatement } from './holds';

/* ------------------------------ conditions in SQL ------------------------------ */

/*
 * The simulator answers conditions the way the engine does: in SQL (condition/holds.ts), on an
 * embedded Postgres (PGlite) that holds one scenario's facts at a time. It is opened on the first
 * condition a run asks and kept for the process; a run that asks none never loads it.
 */

export interface EmbeddedFacts {
  /** The subject, and the user id it is signed in as unless `anonymous`. */
  userId: string;
  anonymous?: boolean;
  events: readonly { event: string; payload: Record<string, unknown>; ts: number }[];
  profile: Record<string, ScalarIR>;
  devices: readonly PushDevice[];
  suppressions: ReadonlyMap<ChannelIR, ReadonlySet<string>>;
}

interface Embedded {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(text: string): Promise<unknown>;
  transaction<T>(fn: (tx: Omit<Embedded, 'transaction'>) => Promise<T>): Promise<T>;
}

let embedded: Promise<Embedded> | undefined;

function openEmbedded(): Promise<Embedded> {
  embedded ??= (async () => {
    let PGlite: typeof PGliteClass;
    try {
      ({ PGlite } = await import('@electric-sql/pglite'));
    } catch (error) {
      embedded = undefined;
      throw new Error(
        "sendwend/testing answers conditions in SQL, on '@electric-sql/pglite': add it to your dev dependencies",
        { cause: error }
      );
    }
    const db: Embedded = await PGlite.create();
    await db.exec(renderPostgresDdl(DEFAULT_SCHEMA));
    return db;
  })();
  return embedded;
}

const qualified = (key: 'event' | 'profile' | 'device' | 'suppression' | 'identity') =>
  `"${DEFAULT_SCHEMA}"."${TABLES[key].name}"`;

const TABLE_NAMES = {
  event: qualified('event'),
  profile: qualified('profile'),
  device: qualified('device'),
  suppression: qualified('suppression'),
  identity: qualified('identity'),
};

export async function embeddedHolds(
  facts: EmbeddedFacts,
  question: HoldsQuestion,
  segments: ReadonlyMap<string, ConditionIR>
): Promise<boolean> {
  const db = await openEmbedded();
  const { text, params } = holdsStatement(question, TABLE_NAMES, segments);
  const t = TABLE_NAMES;
  return db.transaction(async (tx) => {
    await tx.exec(
      `DELETE FROM ${t.event}; DELETE FROM ${t.profile}; DELETE FROM ${t.device}; DELETE FROM ${t.suppression}; DELETE FROM ${t.identity};`
    );
    await tx.query(
      `INSERT INTO ${t.event} (id, event_id, subject_id, name, ts, payload)
       SELECT e.id, e.id::text, $1, e.name,
         to_timestamp(e.ts / 1000), coalesce(e.payload, '{}'::jsonb)
       FROM jsonb_to_recordset($2::text::jsonb) AS e(id uuid, name text, ts double precision, payload jsonb)`,
      [
        facts.userId,
        JSON.stringify(
          facts.events.map((e) => ({ id: uuidv7(), name: e.event, ts: e.ts, payload: e.payload }))
        ),
      ]
    );
    await tx.query(`INSERT INTO ${t.profile} (subject_id, props) VALUES ($1, $2::text::jsonb)`, [
      facts.userId,
      JSON.stringify(facts.profile),
    ]);
    // The scenario's user is their own subject, signed in under the same id unless anonymous
    if (facts.anonymous !== true) {
      await tx.query(
        `INSERT INTO ${t.identity} (kind, value, subject_id, created_at) VALUES ('user', $1, $1, now())`,
        [facts.userId]
      );
    }
    await tx.query(
      `INSERT INTO ${t.device} (subject_id, token, platform, created_at, updated_at)
       SELECT $1, d.token, d.platform, now(), now()
       FROM jsonb_to_recordset($2::text::jsonb) AS d(token text, platform text)`,
      [
        facts.userId,
        JSON.stringify(facts.devices.map((d) => ({ token: d.token, platform: d.platform }))),
      ]
    );
    const opted = [...facts.suppressions].flatMap(([channel, topics]) =>
      [...topics].map((topic) => ({ channel, topic: topic === '*' ? null : topic }))
    );
    await tx.query(
      `INSERT INTO ${t.suppression} (subject_id, channel, topic, ts)
       SELECT $1, s.channel, s.topic, now()
       FROM jsonb_to_recordset($2::text::jsonb) AS s(channel text, topic text)`,
      [facts.userId, JSON.stringify(opted)]
    );
    const rows = await tx.query<{ holds: boolean }>(text, params);
    return rows.rows.at(0)?.holds ?? false;
  });
}

import { compileCondition } from '../condition/compile';
import {
  type HoldsQuestion,
  NO_SEGMENTS,
  holdsStatement,
  mentionsSegment,
} from '../condition/holds';
import { dateTimeMs } from '../date-time';
import type { PushDevice } from '../engine/ports';
import { type BundleIR, ConditionIR, ReentryIR, WorkflowIR } from '../ir';
import { type ErasureState, SubjectMergedError, UserErasedError } from './erasure';
import type {
  AdmittedEntry,
  BroadcastRevision,
  BroadcastRun,
  BundleVersion,
  DateCandidate,
  DeviceInput,
  DueDateTrigger,
  EntryInput,
  EntryOutcome,
  EntryState,
  EventInput,
  EventWindow,
  ExecutionRecord,
  ExecutionRegistry,
  ExecutionStart,
  JourneyReporting,
  JourneyStore,
  ProfileProps,
  ResolvedSubject,
  RunningInstance,
  RunningPin,
  SegmentTriggerRoute,
  SubjectIds,
  SubjectMerge,
  SuppressionChanges,
  TriggerRoute,
  UnadmittedEntry,
} from './index';
import { PostgresReporting } from './postgres-reporting';
import { SegmentEngine } from './segments';
import { type SqlClientLike, uuidFloor, uuidv7 } from './sql';
import {
  type ColumnType,
  DEFAULT_SCHEMA,
  TABLES,
  type TableKey,
  assertSchemaName,
  columnName,
  indexName,
  uniqueConstraintName,
} from './tables';
import { beginReadCommitted, lockUser, lockUserTransaction } from './user-lock';

export { DEFAULT_SCHEMA } from './tables';
export { type SqlClientLike, uuidv7 } from './sql';

export interface PostgresJourneyStoreOptions {
  /**
   * The Postgres schema the engine's tables live in — `workflow` by default, the config's
   * `database.schema` under journeyWorker. A schema of its own keeps the tables apart from the
   * app's. The host creates them with its own migrations, from the drizzle file
   * `renderDrizzleSchema` generates (or the plain `renderPostgresDdl`).
   */
  schema?: string;
}

/** information_schema's udt_name per column type. */
const UDT: Record<ColumnType, string> = {
  uuid: 'uuid',
  text: 'text',
  jsonb: 'jsonb',
  timestamptz: 'timestamptz',
  integer: 'int4',
  boolean: 'bool',
};

/** Epoch milliseconds → timestamptz, so the tables keep the database's native type. */
/**
 * An identity's kind: a `user` id, a visitor's `anonymous` id, or the `email` digest of an
 * address a transactional message went to with no user (an anonymous subject of its own).
 */
type IdentityKind = 'user' | 'anonymous' | 'email';

/** The address as the `email` identity keys it: trimmed, lower-cased, SHA-256 in hex. */
async function addressDigest(address: string): Promise<string> {
  const bytes = new TextEncoder().encode(address.trim().toLowerCase());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const TS = (param: string) => `to_timestamp(${param}::double precision / 1000)`;
/** A timestamptz column as epoch milliseconds, the inverse of `TS`. */
const MS = (column: string) => `(extract(epoch FROM ${column}) * 1000)::double precision`;

/** A broadcast's run as `date_run` keeps it. */
function broadcastRun(row: {
  at: number | string;
  entered: number;
  finished_at: number | string | null;
  skipped: string | null;
}): BroadcastRun {
  return {
    at: Number(row.at),
    entered: row.entered,
    finishedAt: row.finished_at === null ? undefined : Number(row.finished_at),
    skipped: row.skipped ?? undefined,
  };
}

function asJson<T>(value: unknown): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

/**
 * The journey data plane on Postgres: native types where Postgres has them
 * (jsonb, timestamptz), and the concurrency guarantees come from the database: the user lock for the entry ledger, ON CONFLICT for
 * idempotent subscriptions, a transaction for the route swap, a jsonb merge
 * for /identify. The tables are declared in tables.ts.
 *
 * Every write about a user is conditional on their erasure tombstone not existing
 * (`INSERT ... SELECT ... WHERE NOT EXISTS`, see `notErased`), and runs in a transaction that
 * holds the user's advisory lock (`lockUser`, the protocol in user-lock.ts): an event, a
 * profile merge, a device, a subscription, a segment membership with its starts, an entry, an
 * admission, and the reporting's instance and message rows (postgres-reporting.ts). The
 * erasure's two steps, `requestErasure` and `forgetUser`, take the same lock. Under READ
 * COMMITTED a conditional write sees only what was committed when its statement began, and an
 * erasure sees only rows committed when it looked — so without the lock a write's transaction
 * could commit its rows after the erase deleted everything (the user comes back), and a runner
 * could admit itself after the tombstone (the instance runs on). With it, every write and the
 * erasure of one user run one after another: a write either commits before the tombstone,
 * where the erasure finds and deletes it, or waits for the lock, reads the tombstone and is
 * refused (`UserErasedError`). Nothing lands after the erase, so there is no second pass. The
 * conditional statement stays the in-transaction check; a write that wrote nothing reads the
 * tombstone on that path only, to tell a refusal from a plain no-op (`refuseIfErased`).
 * Suppressions are the one exception: an opt-out is written whatever the user's state.
 */
export class PostgresJourneyStore implements JourneyStore {
  private readonly t: Record<TableKey, string>;
  private readonly schema: string;
  readonly reporting: JourneyReporting;
  readonly executions: ExecutionRegistry;
  readonly segments: SegmentEngine;

  constructor(
    private readonly sql: SqlClientLike,
    options: PostgresJourneyStoreOptions = {}
  ) {
    this.schema = assertSchemaName(options.schema ?? DEFAULT_SCHEMA);
    const qualify = (name: string) => `"${this.schema}"."${name}"`;
    this.t = Object.fromEntries(
      (Object.keys(TABLES) as TableKey[]).map((key) => [key, qualify(TABLES[key].name)])
    ) as Record<TableKey, string>;
    this.reporting = new PostgresReporting(sql, this.t, this.schema);
    this.executions = new PostgresExecutions(sql, this.t.execution, this.t.entry);
    this.segments = new SegmentEngine(sql, this.t, this.schema);
  }

  /**
   * What the live database lacks against tables.ts: missing tables, missing columns, a column
   * of another type or nullability, and missing unique indexes (the store's ON CONFLICT targets
   * — without one the first ingest fails, not the deploy). Read-only — the engine never migrates
   * the host's database; a deploy fails with these problems listed, and the fix is to regenerate
   * the drizzle file and run the host's migrations.
   */
  async checkSchema(): Promise<string[]> {
    // In a transaction, so Hyperdrive answers from the database, not from its read cache — a
    // deploy right after the migration must see the new columns
    const { columns, indexes } = await this.sql.transaction(async (tx) => ({
      columns: await tx.query<{
        table_name: string;
        column_name: string;
        udt_name: string;
        is_nullable: string;
      }>(
        `SELECT table_name, column_name, udt_name, is_nullable FROM information_schema.columns WHERE table_schema = $1`,
        [this.schema]
      ),
      indexes: await tx.query<{ tablename: string; indexname: string; indexdef: string }>(
        `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = $1`,
        [this.schema]
      ),
    }));
    const live = new Map(columns.map((row) => [`${row.table_name}.${row.column_name}`, row]));
    const tables = new Set(columns.map((row) => row.table_name));
    const liveIndexes = new Map(indexes.map((row) => [`${row.tablename}.${row.indexname}`, row]));
    const problems: string[] = [];
    for (const spec of Object.values(TABLES)) {
      const where = `"${this.schema}"."${spec.name}"`;
      if (!tables.has(spec.name)) {
        problems.push(`table ${where} is missing`);
        continue;
      }
      for (const [key, column] of Object.entries(spec.columns)) {
        const name = columnName(key);
        const row = live.get(`${spec.name}.${name}`);
        if (row === undefined) problems.push(`column ${where}."${name}" is missing`);
        else if (row.udt_name !== UDT[column.type])
          problems.push(
            `column ${where}."${name}" is ${row.udt_name}, expected ${UDT[column.type]}`
          );
        else if ((row.is_nullable === 'YES') !== (column.nullable === true))
          problems.push(
            `column ${where}."${name}" should be ${column.nullable ? 'nullable' : 'NOT NULL'}`
          );
      }
      // The names drizzle-kit and renderPostgresDdl both give an unnamed unique index
      for (const keys of spec.uniqueIndexes ?? []) {
        const name = indexName(spec, keys);
        const row = liveIndexes.get(`${spec.name}.${name}`);
        if (row === undefined) problems.push(`missing unique index "${this.schema}"."${name}"`);
        else if (!/^CREATE UNIQUE INDEX/i.test(row.indexdef))
          problems.push(`index "${this.schema}"."${name}" is not unique`);
      }
      // A unique constraint is backed by an index of its name; its definition says how nulls compare
      for (const unique of spec.uniqueConstraints ?? []) {
        const name = uniqueConstraintName(spec, unique);
        const row = liveIndexes.get(`${spec.name}.${name}`);
        if (row === undefined) {
          problems.push(`missing unique constraint "${this.schema}"."${name}"`);
        } else if (!/^CREATE UNIQUE INDEX/i.test(row.indexdef)) {
          problems.push(`index "${this.schema}"."${name}" is not unique`);
        } else if (!/NULLS NOT DISTINCT/i.test(row.indexdef)) {
          problems.push(`unique constraint "${this.schema}"."${name}" must be NULLS NOT DISTINCT`);
        }
      }
    }
    return problems;
  }

  async insertEvent(input: EventInput): Promise<boolean> {
    // The row key stays a UUID v7 (the house rule for every table); the
    // sender's occurrence id lives in event_id, unique per user, which is
    // what makes a second delivery a no-op. ON CONFLICT DO NOTHING + RETURNING
    // reports which of the two happened without a second round trip.
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, input.subject);
      const rows = await tx.query(
        `INSERT INTO ${this.t.event} (id, event_id, subject_id, name, ts, payload)
         SELECT $1::uuid, $2, $3, $4, ${TS('$5')}, $6::text::jsonb ${this.notErased('$3')}
         ON CONFLICT (subject_id, event_id) DO NOTHING RETURNING id`,
        [
          uuidv7(input.ts),
          input.id,
          input.subject,
          input.event,
          input.ts,
          JSON.stringify(input.payload),
        ]
      );
      if (rows.length > 0) return true;
      // Nothing written: a duplicate, unless the tombstone refused it
      await this.refuseIfErased(tx, input.subject);
      return false;
    });
  }

  async storedEvent(
    subject: string,
    id: string
  ): Promise<{ event: string; ts: number; payload: Record<string, unknown> } | undefined> {
    // In a transaction, so Hyperdrive answers from the database: the caller asks right after
    // an insert that found the row there, and a cached read could still miss it
    const rows = await this.sql.transaction((tx) =>
      tx.query<{ name: string; ts: number | string; payload: unknown }>(
        `SELECT name, (extract(epoch from ts) * 1000)::double precision AS ts, payload
         FROM ${this.t.event} WHERE subject_id = $1 AND event_id = $2`,
        [subject, id]
      )
    );
    const row = rows.at(0);
    if (row === undefined) return undefined;
    return {
      event: row.name,
      ts: Math.round(Number(row.ts)),
      payload: asJson<Record<string, unknown>>(row.payload),
    };
  }

  /**
   * The condition every write about a subject carries: no erasure tombstone for `$user`, and not
   * merged into a user since the caller resolved it (the write would belong to nobody).
   */
  private notErased(user: string): string {
    return `WHERE NOT EXISTS (SELECT 1 FROM ${this.t.erasure} WHERE subject_id = ${user})
      AND NOT EXISTS (SELECT 1 FROM ${this.t.subject} WHERE id = ${user} AND kind = 'merged')`;
  }

  /**
   * A conditional write wrote nothing: on that path only, read why. Throws when the tombstone
   * refused it; returns when the statement had another reason (a duplicate, an entry taken).
   */
  private async refuseIfErased(sql: SqlClientLike, subject: string): Promise<void> {
    const rows = await sql.query<{ erased: boolean; merged: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ${this.t.erasure} WHERE subject_id = $1) AS erased,
         EXISTS (SELECT 1 FROM ${this.t.subject} WHERE id = $1 AND kind = 'merged') AS merged`,
      [subject]
    );
    const row = rows.at(0);
    if (row?.erased === true) throw new UserErasedError(subject);
    if (row?.merged === true) throw new SubjectMergedError(subject);
  }

  /**
   * The first two statements of every transaction that writes about the user (user-lock.ts):
   * READ COMMITTED, then the user's advisory lock, held until the transaction ends. Any read
   * about the user comes after, on a snapshot taken once the lock is held.
   */
  private lockUser(tx: SqlClientLike, subject: string): Promise<void> {
    return lockUserTransaction(tx, this.schema, subject);
  }

  /** The event rows of one user and name, within the window's bounds (both inclusive). */
  private eventWindow(subject: string, event: string, window?: EventWindow) {
    const params: unknown[] = [subject, event];
    let where = 'subject_id = $1 AND name = $2';
    if (window?.sinceMs !== undefined) {
      params.push(window.sinceMs);
      where += ` AND ts >= ${TS(`$${params.length}`)}`;
    }
    if (window?.untilMs !== undefined) {
      params.push(window.untilMs);
      where += ` AND ts <= ${TS(`$${params.length}`)}`;
    }
    return { where, params };
  }

  async countEvents(
    subject: string,
    event: string,
    window?: EventWindow,
    atLeast?: number
  ): Promise<number> {
    const { where, params } = this.eventWindow(subject, event, window);
    // A LIMITed inner scan stops on the (subject_id, name, ts) index once enough rows are seen
    const capped = atLeast !== undefined && Number.isInteger(atLeast) && atLeast > 0;
    if (capped) params.push(atLeast);
    const rows = await this.sql.query<{ c: number | string }>(
      capped
        ? `SELECT count(*)::int AS c FROM (SELECT 1 FROM ${this.t.event} WHERE ${where} LIMIT $${params.length}) capped`
        : `SELECT count(*)::int AS c FROM ${this.t.event} WHERE ${where}`,
      params
    );
    return Number(rows.at(0)?.c ?? 0);
  }

  async getProfile(subject: string): Promise<ProfileProps | undefined> {
    const rows = await this.sql.query<{ props: unknown }>(
      `SELECT props FROM ${this.t.profile} WHERE subject_id = $1`,
      [subject]
    );
    const row = rows.at(0);
    return row === undefined ? undefined : asJson<ProfileProps>(row.props);
  }

  async mergeProfile(
    subject: string,
    props: ProfileProps,
    at: number = Date.now()
  ): Promise<ProfileProps> {
    // RFC 7386 merge-patch: jsonb `||` overwrites key by key and jsonb_strip_nulls then drops the
    // keys the patch set to null (the API's only way to unset a property). Under the user's lock,
    // so two concurrent identifies cannot lose each other's keys; a key written later than `at`
    // keeps its value, cleared ones included (their time stays in props_at).
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, subject);
      const existing = await tx.query<{ props_at: unknown }>(
        `SELECT props_at FROM ${this.t.profile} WHERE subject_id = $1`,
        [subject]
      );
      const times = asJson<Record<string, number> | null>(existing[0]?.props_at ?? null) ?? {};
      const patch = Object.fromEntries(
        Object.entries(props).filter(([key]) => (times[key] ?? Number.NEGATIVE_INFINITY) <= at)
      );
      const stamped = { ...times, ...Object.fromEntries(Object.keys(patch).map((k) => [k, at])) };
      const rows = await tx.query<{ props: unknown }>(
        `INSERT INTO ${this.t.profile} (subject_id, props, props_at)
         SELECT $1, jsonb_strip_nulls($2::text::jsonb), $4::text::jsonb ${this.notErased('$1')}
         ON CONFLICT (subject_id) DO UPDATE SET
           props = jsonb_strip_nulls(${this.t.profile}.props || $3::text::jsonb),
           props_at = $4::text::jsonb
         RETURNING props`,
        // EXCLUDED.props would be the stripped insert value, so the update merges the raw patch again
        [subject, JSON.stringify(patch), JSON.stringify(patch), JSON.stringify(stamped)]
      );
      // The upsert always yields its row — unless the tombstone or a merge refused it
      if (rows.length === 0) {
        await this.refuseIfErased(tx, subject);
        throw new UserErasedError(subject);
      }
      return asJson<ProfileProps>(rows[0].props);
    });
  }

  async countDateCandidates(query: {
    filter?: ConditionIR | undefined;
    now: number;
  }): Promise<Record<string, number>> {
    const segments = mentionsSegment(query.filter)
      ? await this.segments.definitions()
      : NO_SEGMENTS;
    const params: unknown[] = [];
    const bind = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const clock = bind(query.now);
    const matches =
      query.filter === undefined
        ? 'TRUE'
        : compileCondition(query.filter, {
            tables: this.t,
            subjectColumn: 'subject_id',
            subject: 'u.subject_id',
            userId: 'u.user_id',
            props: 'p.props',
            now: 'c.now',
            segments,
            bind,
          }).predicate;
    // The users listDateCandidates pages through, counted in one statement
    const rows = await this.sql.query<{ time_zone: string | null; count: number | string }>(
      `SELECT coalesce(p.props->>'time_zone', '') AS time_zone, count(*)::bigint AS count
       FROM (
         SELECT s.id AS subject_id, i.value AS user_id
         FROM ${this.t.subject} s
         JOIN ${this.t.identity} i ON i.subject_id = s.id AND i.kind = 'user'
         WHERE s.kind = 'user'
       ) u
       CROSS JOIN (SELECT to_timestamp(${clock}::double precision / 1000) AS now) c
       LEFT JOIN ${this.t.profile} p ON p.subject_id = u.subject_id
       WHERE ${matches}
       GROUP BY 1`,
      params
    );
    // No prototype: a zone is any string a profile holds
    const counts = Object.create(null) as Record<string, number>;
    for (const row of rows) counts[row.time_zone ?? ''] = Number(row.count);
    return counts;
  }

  async listDateCandidates(page: {
    filter?: ConditionIR | undefined;
    now: number;
    after?: string | undefined;
    limit: number;
  }): Promise<DateCandidate[]> {
    if (page.limit <= 0) return [];
    const segments = mentionsSegment(page.filter) ? await this.segments.definitions() : NO_SEGMENTS;
    const windowSize = Math.max(page.limit * 10, 5_000);
    const results: DateCandidate[] = [];
    let cursor = page.after;

    while (results.length < page.limit) {
      const params: unknown[] = [];
      const bind = (value: unknown) => {
        params.push(value);
        return `$${params.length}`;
      };
      const clock = bind(page.now);
      const matches =
        page.filter === undefined
          ? 'TRUE'
          : compileCondition(page.filter, {
              tables: this.t,
              subjectColumn: 'subject_id',
              subject: 'u.subject_id',
              userId: 'u.user_id',
              props: 'p.props',
              now: 'c.now',
              segments,
              bind,
            }).predicate;
      const boundWindow = bind(windowSize);
      const cursorFilter = cursor === undefined ? '' : ` AND s.id > ${bind(cursor)}::text`;
      const remaining = bind(page.limit - results.length);
      const rows = await this.sql.query<{
        scanned: number | string;
        last_scanned: string | null;
        rows: unknown;
      }>(
        `WITH u AS MATERIALIZED (
           -- A date trigger is about users: an anonymous subject is not one until they sign in
           SELECT s.id AS subject_id, i.value AS user_id
           FROM ${this.t.subject} s
           JOIN ${this.t.identity} i ON i.subject_id = s.id AND i.kind = 'user'
           WHERE s.kind = 'user'${cursorFilter}
           ORDER BY s.id
           LIMIT ${boundWindow}::int
         ),
         matched AS (
           SELECT u.subject_id, p.props->>'time_zone' AS time_zone
           FROM u
           CROSS JOIN (SELECT to_timestamp(${clock}::double precision / 1000) AS now) c
           LEFT JOIN ${this.t.profile} p ON p.subject_id = u.subject_id
           WHERE ${matches}
           ORDER BY u.subject_id
           LIMIT ${remaining}::int
         )
         SELECT
           (SELECT count(*)::int FROM u) AS scanned,
           (SELECT subject_id FROM u ORDER BY subject_id DESC LIMIT 1) AS last_scanned,
           coalesce(
             (SELECT json_agg(json_strip_nulls(json_build_object('subject', subject_id, 'timeZone', time_zone)) ORDER BY subject_id) FROM matched),
             '[]'::json
           ) AS rows`,
        params
      );
      const summary = rows.at(0);
      if (summary === undefined) break;
      const batch = asJson<DateCandidate[]>(summary.rows);
      results.push(...batch);
      const scanned = Number(summary.scanned);
      if (
        results.length >= page.limit ||
        scanned < windowSize ||
        summary.last_scanned === null ||
        summary.last_scanned === cursor
      ) {
        break;
      }
      cursor = summary.last_scanned;
    }
    return results;
  }

  listDevices(subject: string): Promise<PushDevice[]> {
    return this.sql.query<PushDevice>(
      `SELECT token, platform FROM ${this.t.device} WHERE subject_id = $1 ORDER BY updated_at DESC`,
      [subject]
    );
  }

  async upsertDevice(device: DeviceInput): Promise<string[]> {
    const { deviceId = null, subject, token, platform, at } = device;
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, subject);
      // Who held this token, or this device under an older token: their device waits must wake
      const previous = await tx.query<{ token: string; subject_id: string; signed_out: boolean }>(
        `SELECT d.token, d.subject_id,
                NOT EXISTS (SELECT 1 FROM ${this.t.identity} i WHERE i.subject_id = d.subject_id) AS signed_out
         FROM ${this.t.device} d WHERE d.token = $1 OR d.device_id = $2 FOR UPDATE OF d`,
        [token, deviceId]
      );
      // A device id is only the client's word. A new token replaces the old one for the same
      // owner, or one signed out of (held by nobody the app names); someone else's token keeps
      // working, it only stops naming this device.
      for (const row of previous) {
        if (row.token === token) continue;
        await tx.query(
          row.subject_id === subject || row.signed_out
            ? `DELETE FROM ${this.t.device} WHERE token = $1`
            : `UPDATE ${this.t.device} SET device_id = NULL WHERE token = $1`,
          [row.token]
        );
      }
      const rows = await tx.query(
        `INSERT INTO ${this.t.device} (device_id, subject_id, token, platform, created_at, updated_at)
         SELECT $1, $2, $3, $4, ${TS('$5')}, ${TS('$5')} ${this.notErased('$2')}
         ON CONFLICT (token) DO UPDATE SET
           device_id = COALESCE(EXCLUDED.device_id, ${this.t.device}.device_id),
           subject_id = EXCLUDED.subject_id,
           platform = EXCLUDED.platform,
           updated_at = EXCLUDED.updated_at
         RETURNING token`,
        [deviceId, subject, token, platform, at]
      );
      if (rows.length === 0) {
        await this.refuseIfErased(tx, subject);
        throw new UserErasedError(subject);
      }
      const owners = previous.flatMap((row) =>
        row.subject_id === subject ? [] : [row.subject_id]
      );
      return [...new Set(owners)];
    });
  }

  /**
   * The subject an id names, made with it on first use, in one statement. An anonymous one is
   * marked as heard from. Undefined only when a concurrent first use of the same id has not
   * committed yet: the caller asks again.
   */
  private async subjectFor(
    kind: IdentityKind,
    value: string,
    at: number,
    sql: SqlClientLike = this.sql
  ): Promise<{ subject: string; kind: string } | undefined> {
    const rows = await sql.query<{ subject: string; kind: string }>(
      `WITH mapped AS (
         INSERT INTO ${this.t.identity} (kind, value, subject_id, created_at)
         VALUES ($1, $2, $3, ${TS('$4')})
         ON CONFLICT (kind, value) DO NOTHING
         RETURNING subject_id
       ),
       made AS (
         INSERT INTO ${this.t.subject} (id, kind, created_at, seen_at)
         SELECT subject_id, $5, ${TS('$4')}, ${TS('$4')} FROM mapped
         RETURNING id, kind
       ),
       touched AS (
         UPDATE ${this.t.subject} s SET seen_at = GREATEST(s.seen_at, ${TS('$4')})
         FROM ${this.t.identity} i
         WHERE i.kind = $1 AND i.value = $2 AND s.id = i.subject_id AND s.kind = 'anonymous'
           AND NOT EXISTS (SELECT 1 FROM mapped)
         RETURNING s.id, s.kind
       )
       SELECT id AS subject, kind FROM made
       UNION ALL SELECT id, kind FROM touched
       UNION ALL
       SELECT s.id, s.kind FROM ${this.t.identity} i JOIN ${this.t.subject} s ON s.id = i.subject_id
       WHERE i.kind = $1 AND i.value = $2 AND s.kind <> 'anonymous'
         AND NOT EXISTS (SELECT 1 FROM mapped)`,
      [kind, value, uuidv7(at), at, kind === 'user' ? 'user' : 'anonymous']
    );
    return rows.at(0);
  }

  private async subjectOf(
    kind: IdentityKind,
    value: string,
    at: number,
    sql: SqlClientLike = this.sql
  ): Promise<{ subject: string; kind: string; erased?: boolean }> {
    // Nearly every call names someone known: one read, no write, and the tombstone with it
    const known = await sql.query<{ subject: string; kind: string; erased: boolean }>(
      `SELECT s.id AS subject, s.kind,
         EXISTS (SELECT 1 FROM ${this.t.erasure} e WHERE e.subject_id = s.id) AS erased
       FROM ${this.t.identity} i JOIN ${this.t.subject} s ON s.id = i.subject_id
       WHERE i.kind = $1 AND i.value = $2`,
      [kind, value]
    );
    const hit = known.at(0);
    if (hit !== undefined) {
      if (hit.kind !== 'anonymous') return hit;
      // Heard from: what keeps an anonymous subject from the idle prune, which asks again under
      // the subject's lock. Still there means it stays; gone means the prune took it between the
      // read and here, and the id makes someone new below.
      const touched = await sql.query(
        `UPDATE ${this.t.subject} SET seen_at = GREATEST(seen_at, ${TS('$2')})
         WHERE id = $1 AND kind = 'anonymous' RETURNING id`,
        [hit.subject, at]
      );
      if (touched.length > 0) return hit;
    }
    // A second try sees the concurrent first use committed
    const found =
      (await this.subjectFor(kind, value, at, sql)) ??
      (await this.subjectFor(kind, value, at, sql));
    if (found === undefined) throw new Error(`no subject for the ${kind} id ${value}`);
    return found;
  }

  async addressSubject(address: string, at: number): Promise<string> {
    // Keyed by a digest, so the identity row holds no address: what a copy said is the message's
    return (await this.subjectOf('email', await addressDigest(address), at)).subject;
  }

  async resolveSubject(ids: SubjectIds, at: number): Promise<ResolvedSubject> {
    const { userId, visitorId } = ids;
    if (userId === undefined) {
      if (visitorId === undefined) throw new Error('resolveSubject: a user id or a visitor id');
      const { subject, kind, erased } = await this.subjectOf('anonymous', visitorId, at);
      return { subject, anonymous: kind === 'anonymous', erased };
    }
    if (visitorId === undefined) {
      const { subject, erased } = await this.subjectOf('user', userId, at);
      return { subject, anonymous: false, erased };
    }
    // The common case, every signed-in batch: both ids already name the same subject
    const known = await this.sql.query<{ kind: string; subject_id: string; erased: boolean }>(
      `SELECT i.kind, i.subject_id,
         EXISTS (SELECT 1 FROM ${this.t.erasure} e WHERE e.subject_id = i.subject_id) AS erased
       FROM ${this.t.identity} i
       WHERE (i.kind = 'user' AND i.value = $1) OR (i.kind = 'anonymous' AND i.value = $2)`,
      [userId, visitorId]
    );
    const userRow = known.find((row) => row.kind === 'user');
    const user = userRow?.subject_id;
    const anonymous = known.find((row) => row.kind === 'anonymous')?.subject_id;
    if (userRow !== undefined && user === anonymous) {
      return { subject: userRow.subject_id, anonymous: false, erased: userRow.erased };
    }
    const install = anonymous ?? (await this.subjectOf('anonymous', visitorId, at)).subject;
    return this.sql.transaction(async (tx) => {
      await beginReadCommitted(tx);
      const owner = await tx.query<{ subject_id: string }>(
        `SELECT subject_id FROM ${this.t.identity} WHERE kind = 'user' AND value = $1`,
        [userId]
      );
      const target = owner.at(0)?.subject_id;
      // In one order, so two sign-ins cannot deadlock
      for (const key of [install, ...(target === undefined ? [] : [target])].sort()) {
        await lockUser(tx, this.schema, key);
      }
      const state = await tx.query<{ kind: string; erased: boolean }>(
        `SELECT s.kind, EXISTS (SELECT 1 FROM ${this.t.erasure} e WHERE e.subject_id = ANY($2::text[])) AS erased
         FROM ${this.t.subject} s WHERE s.id = $1`,
        [install, [install, ...(target === undefined ? [] : [target])]]
      );
      if (state.at(0)?.erased === true) throw new UserErasedError(target ?? install);
      if (state.at(0)?.kind !== 'anonymous') {
        // Signed in before, as someone: it stays theirs
        if (target === undefined) {
          return {
            subject: (await this.subjectOf('user', userId, at, tx)).subject,
            anonymous: false,
          };
        }
        if (target !== install) {
          console.warn(`[workflow] visitor ${visitorId} stays with its first user, not ${userId}`);
        }
        return { subject: target, anonymous: false };
      }
      if (target === undefined) {
        // A new user: the anonymous subject becomes them, and nothing moves
        const claimed = await tx.query(
          `INSERT INTO ${this.t.identity} (kind, value, subject_id, created_at)
           VALUES ('user', $1, $2, ${TS('$3')}) ON CONFLICT (kind, value) DO NOTHING RETURNING subject_id`,
          [userId, install, at]
        );
        if (claimed.length === 0) throw new Error(`user ${userId} signed in concurrently; retry`);
        await tx.query(
          `UPDATE ${this.t.subject} SET kind = 'user', seen_at = GREATEST(seen_at, ${TS('$2')})
           WHERE id = $1`,
          [install, at]
        );
        return { subject: install, anonymous: false, promoted: true };
      }
      const merge = await this.mergeSubject(tx, install, target, at);
      return { subject: target, anonymous: false, merge };
    });
  }

  async findSubject(ids: SubjectIds): Promise<string | undefined> {
    const rows = await this.sql.query<{ subject_id: string; kind: string }>(
      `SELECT subject_id, kind FROM ${this.t.identity}
       WHERE (kind = 'user' AND value = $1) OR (kind = 'anonymous' AND value = $2)`,
      [ids.userId ?? null, ids.visitorId ?? null]
    );
    return (rows.find((row) => row.kind === 'user') ?? rows.at(0))?.subject_id;
  }

  async userIdOf(subject: string): Promise<string | undefined> {
    const rows = await this.sql.query<{ value: string }>(
      `SELECT value FROM ${this.t.identity} WHERE subject_id = $1 AND kind = 'user'`,
      [subject]
    );
    return rows.at(0)?.value;
  }

  async pruneAnonymous(before: number, limit: number): Promise<number> {
    const idle = `s.kind = 'anonymous' AND s.seen_at < ${TS('$1')}
      AND NOT EXISTS (SELECT 1 FROM ${this.t.device} d WHERE d.subject_id = s.id)
      AND NOT EXISTS (SELECT 1 FROM ${this.t.entry} e WHERE e.subject_id = s.id AND e.status = 'running')
      AND NOT EXISTS (SELECT 1 FROM ${this.t.erasure} x WHERE x.subject_id = s.id)`;
    const candidates = await this.sql.query<{ id: string }>(
      `SELECT s.id FROM ${this.t.subject} s WHERE ${idle} ORDER BY s.seen_at LIMIT $2`,
      [before, limit]
    );
    let pruned = 0;
    for (const { id } of candidates) {
      await this.sql.transaction(async (tx) => {
        await this.lockUser(tx, id);
        // Asked again under the lock: they may have come back, or signed in, since the list
        const gone = await tx.query(
          `DELETE FROM ${this.t.subject} s WHERE s.id = $2 AND ${idle} RETURNING s.id`,
          [before, id]
        );
        if (gone.length === 0) return;
        await tx.query(`DELETE FROM ${this.t.identity} WHERE subject_id = $1`, [id]);
        await this.deleteSubjectRows(tx, id);
        pruned += 1;
      });
    }
    await this.pruneMerged(before, limit);
    return pruned;
  }

  async pruneMerged(before: number, limit: number): Promise<number> {
    // Merged subjects only stay to refuse writes that were on their way: long gone by now
    const rows = await this.sql.query(
      `DELETE FROM ${this.t.subject} WHERE id IN (
         SELECT id FROM ${this.t.subject} WHERE kind = 'merged' AND seen_at < ${TS('$1')} LIMIT $2)
       RETURNING 1 AS x`,
      [before, limit]
    );
    return rows.length;
  }

  async pruneMessageContent(before: number, limit: number): Promise<number> {
    // The copy's id is a UUID v7 minted at its send: every id below the first one of `before`'s
    // millisecond was sent earlier, so the primary key alone finds them, oldest first
    const rows = await this.sql.query(
      `DELETE FROM ${this.t.messageContent} WHERE message_id IN (
         SELECT message_id FROM ${this.t.messageContent} WHERE message_id < $1::uuid
         ORDER BY message_id LIMIT $2)
       RETURNING 1 AS x`,
      [uuidFloor(before), limit]
    );
    return rows.length;
  }

  async entryOwner(instanceId: string): Promise<string | undefined> {
    const rows = await this.sql.query<{ subject_id: string }>(
      `SELECT subject_id FROM ${this.t.entry} WHERE instance_id = $1`,
      [instanceId]
    );
    return rows[0]?.subject_id;
  }

  /**
   * The anonymous subject signed in as an existing user, under both locks: its rows move to the
   * user, once, and its ids map to the user from here on. The subject itself goes.
   */
  private async mergeSubject(
    tx: SqlClientLike,
    from: string,
    into: string,
    at: number
  ): Promise<SubjectMerge> {
    // The user's own entry wins: the anonymous copy of that journey stops
    const dropped = await tx.query<{ instance_id: string }>(
      `DELETE FROM ${this.t.entry} v USING ${this.t.entry} u
       WHERE v.subject_id = $1 AND u.subject_id = $2 AND u.workflow = v.workflow
       RETURNING v.instance_id`,
      [from, into]
    );
    const droppedIds = dropped.map((row) => row.instance_id);
    if (droppedIds.length > 0) {
      // Gone with its entry: nothing should wake it; Node runs are cleared; reporting marks the
      // dropped instance exited instead of migrating it as running. Keep `execution` intact so
      // `stopInstance` on AWS can still find its ARN and stop the durable execution.
      await tx.query(`DELETE FROM ${this.t.subscription} WHERE wake_handle = ANY($1::text[])`, [
        droppedIds,
      ]);
      await tx.query(`DELETE FROM ${this.t.runStep} WHERE instance_id = ANY($1::text[])`, [
        droppedIds,
      ]);
      await tx.query(`DELETE FROM ${this.t.run} WHERE instance_id = ANY($1::text[])`, [droppedIds]);
      await tx.query(
        `UPDATE ${this.t.instance} SET status = 'exited', finished_at = coalesce(finished_at, ${TS('$2')})
         WHERE instance_id = ANY($1::text[]) AND status = 'running'`,
        [droppedIds, at]
      );
    }
    // One occurrence per id: a repeat the user already has is not moved
    await tx.query(
      `DELETE FROM ${this.t.event} v USING ${this.t.event} u
       WHERE v.subject_id = $1 AND u.subject_id = $2 AND u.event_id = v.event_id`,
      [from, into]
    );
    const events = await tx.query<{ name: string }>(
      `SELECT DISTINCT name FROM ${this.t.event} WHERE subject_id = $1`,
      [from]
    );
    // An opt-out made before sign-in still holds
    await tx.query(
      `INSERT INTO ${this.t.suppression} (subject_id, channel, topic, ts)
       SELECT $2, channel, topic, ts FROM ${this.t.suppression} WHERE subject_id = $1
       ON CONFLICT (subject_id, channel, topic) DO NOTHING`,
      [from, into]
    );
    await tx.query(`DELETE FROM ${this.t.suppression} WHERE subject_id = $1`, [from]);
    const props = await this.mergeProfileInto(tx, from, into);
    for (const table of [
      this.t.event,
      this.t.entry,
      this.t.execution,
      this.t.subscription,
      this.t.instance,
      this.t.message,
      this.t.identity,
    ]) {
      await tx.query(`UPDATE ${table} SET subject_id = $2 WHERE subject_id = $1`, [from, into]);
    }
    await tx.query(
      `UPDATE ${this.t.device} SET subject_id = $2, updated_at = ${TS('$3')} WHERE subject_id = $1`,
      [from, into, at]
    );
    // What it was in, it is not any more: the user's own membership is refreshed after
    for (const table of [
      this.t.segmentMember,
      this.t.segmentStart,
      this.t.segmentState,
      this.t.segmentSubject,
    ]) {
      await tx.query(`DELETE FROM ${table} WHERE subject_id = $1`, [from]);
    }
    // Kept, marked, so a write about it still on its way is refused rather than orphaned
    // (`SubjectMergedError`); `pruneAnonymous` drops it later
    await tx.query(
      // Dated now, not by the batch's `at`: a late sign-in report must not leave a marker the
      // prune takes at once
      `UPDATE ${this.t.subject} SET kind = 'merged', seen_at = now() WHERE id = $1`,
      [from]
    );
    return { from, dropped: droppedIds, events: events.map((row) => row.name), props };
  }

  /**
   * The visitor's properties under the user's, a key the user has a time for going to the later
   * write, one a row older than the times going to the user if they hold it. The visitor's row
   * goes. Answers the keys that moved.
   */
  private async mergeProfileInto(tx: SqlClientLike, from: string, into: string): Promise<string[]> {
    const rows = await tx.query<{ subject_id: string; props: unknown; props_at: unknown }>(
      `SELECT subject_id, props, props_at FROM ${this.t.profile} WHERE subject_id = ANY($1::text[])`,
      [[from, into]]
    );
    const source = rows.find((row) => row.subject_id === from);
    if (source === undefined) return [];
    const to = rows.find((row) => row.subject_id === into);
    const fromTimes = asJson<Record<string, number> | null>(source.props_at ?? null) ?? {};
    const toTimes = asJson<Record<string, number> | null>(to?.props_at ?? null) ?? {};
    const toProps = to === undefined ? {} : asJson<ProfileProps>(to.props);
    const moved = Object.entries(asJson<ProfileProps>(source.props)).filter(([key]) => {
      const written = toTimes[key];
      return written === undefined ? !Object.hasOwn(toProps, key) : (fromTimes[key] ?? 0) > written;
    });
    const props = { ...toProps, ...Object.fromEntries(moved) };
    const times = {
      ...toTimes,
      ...Object.fromEntries(moved.map(([key]) => [key, fromTimes[key] ?? 0])),
    };
    await tx.query(
      `INSERT INTO ${this.t.profile} (subject_id, props, props_at) VALUES ($1, $2::text::jsonb, $3::text::jsonb)
       ON CONFLICT (subject_id) DO UPDATE SET props = EXCLUDED.props, props_at = EXCLUDED.props_at`,
      [into, JSON.stringify(props), JSON.stringify(times)]
    );
    await tx.query(`DELETE FROM ${this.t.profile} WHERE subject_id = $1`, [from]);
    return moved.map(([key]) => key);
  }

  async requestErasure(
    subject: string,
    at: number,
    options: { anonymous?: boolean } = {}
  ): Promise<boolean> {
    // Under the user's lock: a write in flight commits before the tombstone (and is found by
    // the erase) or reads it after (and is refused)
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, subject);
      if (options.anonymous === true) {
        // Asked under the lock a sign-in takes too: a visitor who signed in meanwhile is a user
        const rows = await tx.query<{ kind: string }>(
          `SELECT kind FROM ${this.t.subject} WHERE id = $1`,
          [subject]
        );
        if (rows.at(0)?.kind !== 'anonymous') return false;
      }
      await tx.query(
        `INSERT INTO ${this.t.erasure} (subject_id, requested_at) VALUES ($1, ${TS('$2')})
         ON CONFLICT DO NOTHING`,
        [subject, at]
      );
      return true;
    });
  }

  async pendingErasures(): Promise<string[]> {
    const rows = await this.sql.query<{ subject_id: string }>(
      `SELECT subject_id FROM ${this.t.erasure} WHERE erased_at IS NULL ORDER BY requested_at`
    );
    return rows.map((row) => row.subject_id);
  }

  async erasureState(subject: string): Promise<ErasureState> {
    const rows = await this.sql.query<{ erased: boolean }>(
      `SELECT erased_at IS NOT NULL AS erased FROM ${this.t.erasure} WHERE subject_id = $1`,
      [subject]
    );
    const row = rows.at(0);
    if (row === undefined) return 'none';
    return row.erased ? 'erased' : 'erasing';
  }

  async runningInstances(subject: string): Promise<RunningInstance[]> {
    const rows = await this.sql.query<{ instance_id: string; admitted: boolean }>(
      `SELECT instance_id, admitted_at IS NOT NULL AS admitted
       FROM ${this.t.entry} WHERE subject_id = $1 AND status = 'running'`,
      [subject]
    );
    return rows.map((row) => ({ instanceId: row.instance_id, admitted: row.admitted }));
  }

  async admitInstance(instanceId: string, subject: string): Promise<boolean> {
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, subject);
      // A first admission needs a running entry; an instance once admitted may replay its
      // finalisation after the entry reached a terminal status, under its own instance id (a
      // reclaim resets `admitted_at`, so a superseded attempt cannot). The first admission's
      // time is kept, the status never touched, and the tombstone refuses both.
      const rows = await tx.query(
        `UPDATE ${this.t.entry} SET admitted_at = COALESCE(admitted_at, ${TS('$3')})
         WHERE instance_id = $1 AND subject_id = $2
           AND (status = 'running' OR admitted_at IS NOT NULL)
           AND NOT EXISTS (SELECT 1 FROM ${this.t.erasure} WHERE subject_id = $2)
         RETURNING instance_id`,
        [instanceId, subject, Date.now()]
      );
      return rows.length > 0;
    });
  }

  async forgetUser(subject: string, at: number): Promise<void> {
    await this.sql.transaction(async (tx) => {
      // Under the user's lock, every row committed before the tombstone is visible from here,
      // and no write about the user can commit until this transaction ends
      await this.lockUser(tx, subject);
      await this.deleteSubjectRows(tx, subject);
      // The tombstone stays, now marked erased; the first erase's time is kept by a repeat
      await tx.query(
        `UPDATE ${this.t.erasure} SET erased_at = COALESCE(erased_at, ${TS('$2')}) WHERE subject_id = $1`,
        [subject, at]
      );
    });
  }

  /** Everything kept about a subject but its ids, on a transaction holding their lock. */
  private async deleteSubjectRows(tx: SqlClientLike, subject: string): Promise<void> {
    // Children before the copies they belong to
    for (const child of [
      this.t.messageOpen,
      this.t.messageClick,
      this.t.messageLink,
      this.t.messageContent,
    ]) {
      await tx.query(
        `DELETE FROM ${child} WHERE message_id IN (SELECT id FROM ${this.t.message} WHERE subject_id = $1)`,
        [subject]
      );
    }
    // The self-hosted runtime's own record of the user's instances, found through their entries
    for (const table of [this.t.runStep, this.t.run]) {
      await tx.query(
        `DELETE FROM ${table} WHERE instance_id IN (SELECT instance_id FROM ${this.t.entry} WHERE subject_id = $1)`,
        [subject]
      );
    }
    for (const table of [
      this.t.message,
      this.t.instance,
      this.t.entry,
      this.t.execution,
      this.t.subscription,
      this.t.segmentStart,
      this.t.segmentMember,
      this.t.segmentState,
      this.t.segmentSubject,
      // The opt-outs too: the tombstone keeps the id from ever being sent to again
      this.t.suppression,
      this.t.device,
      this.t.event,
      this.t.profile,
    ]) {
      await tx.query(`DELETE FROM ${table} WHERE subject_id = $1`, [subject]);
    }
  }

  async isSuppressed(subject: string, channel: string, topic?: string): Promise<boolean> {
    // The channel-wide row (topic null) covers every topic; a topic's row covers that topic
    const rows = await this.sql.query(
      `SELECT 1 AS x FROM ${this.t.suppression}
       WHERE subject_id = $1 AND channel = $2 AND (topic IS NULL OR topic = $3::text)`,
      [subject, channel, topic ?? null]
    );
    return rows.length > 0;
  }

  async listSuppressions(subject: string, channel: string): Promise<(string | null)[]> {
    const rows = await this.sql.query<{ topic: string | null }>(
      `SELECT topic FROM ${this.t.suppression} WHERE subject_id = $1 AND channel = $2
       ORDER BY topic NULLS FIRST`,
      [subject, channel]
    );
    return rows.map((row) => row.topic);
  }

  async updateSuppressions(
    subject: string,
    channel: string,
    changes: SuppressionChanges,
    at: number
  ): Promise<(string | null)[]> {
    if (Array.isArray(changes) && changes.length === 0) return [];
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, subject);
      await this.refuseIfErased(tx, subject);
      // The rows as they stand under the user's lock: a change computed from them cannot be
      // overtaken by another request's between the read and the write
      const before = (
        await tx.query<{ topic: string | null }>(
          `SELECT topic FROM ${this.t.suppression} WHERE subject_id = $1 AND channel = $2
           ORDER BY topic NULLS FIRST`,
          [subject, channel]
        )
      ).map((row) => row.topic);
      const list = typeof changes === 'function' ? changes(before) : changes;
      for (const { topic, suppressed } of list) {
        if (suppressed) {
          // The earliest opt-out sets the time: a repeat keeps it, and an imported opt-out
          // dated before the one on record moves it back to when the user first opted out
          await tx.query(
            `INSERT INTO ${this.t.suppression} AS s (subject_id, channel, topic, ts)
             VALUES ($1, $2, $3::text, ${TS('$4')})
             ON CONFLICT (subject_id, channel, topic) DO UPDATE SET ts = LEAST(s.ts, EXCLUDED.ts)`,
            [subject, channel, topic, at]
          );
        } else {
          await tx.query(
            `DELETE FROM ${this.t.suppression}
             WHERE subject_id = $1 AND channel = $2 AND topic IS NOT DISTINCT FROM $3::text`,
            [subject, channel, topic]
          );
        }
      }
      return before;
    });
  }

  async removeDevice(token: string): Promise<string | undefined> {
    const rows = await this.sql.query<{ subject_id: string }>(
      `DELETE FROM ${this.t.device} WHERE token = $1 RETURNING subject_id`,
      [token]
    );
    return rows.at(0)?.subject_id;
  }

  async unbindDevice(token: string, at: number): Promise<string | undefined> {
    // The signed-out install is someone new: an anonymous subject of its own, made with the move.
    // The owner as it was before the update: RETURNING alone would only show the new one
    const rows = await this.sql.query<{ subject_id: string }>(
      `WITH old AS (SELECT token, subject_id FROM ${this.t.device} WHERE token = $1 FOR UPDATE),
       made AS (
         INSERT INTO ${this.t.subject} (id, kind, created_at, seen_at)
         SELECT $2, 'anonymous', ${TS('$3')}, ${TS('$3')} FROM old
       )
       UPDATE ${this.t.device} d SET subject_id = $2, updated_at = ${TS('$3')} FROM old
       WHERE d.token = old.token
       RETURNING old.subject_id`,
      [token, uuidv7(at), at]
    );
    return rows.at(0)?.subject_id;
  }

  async conditionHolds(question: HoldsQuestion): Promise<boolean> {
    // The deployed segments are read only for a condition that names one
    const segments = mentionsSegment(question.condition)
      ? await this.segments.definitions()
      : NO_SEGMENTS;
    const { text, params } = holdsStatement(question, this.t, segments);
    const rows = await this.sql.query<{ holds: boolean }>(text, params);
    return rows.at(0)?.holds ?? false;
  }

  async findTriggers(event: string): Promise<TriggerRoute[]> {
    const rows = await this.sql.query<{
      workflow: string;
      hash: string;
      where_clause: unknown;
      filter: unknown;
      visitors: boolean | null;
      reentry: unknown;
      version: string | null;
    }>(
      `SELECT workflow, hash, "where" AS where_clause, filter, visitors, reentry, version FROM ${this.t.trigger} WHERE event = $1`,
      [event]
    );
    return rows.map((row) => ({
      workflow: row.workflow,
      hash: row.hash,
      where: row.where_clause === null ? null : ConditionIR.parse(asJson(row.where_clause)),
      filter: row.filter === null ? null : ConditionIR.parse(asJson(row.filter)),
      visitors: row.visitors === true,
      reentry: ReentryIR.parse(asJson(row.reentry)),
      version: row.version ?? undefined,
    }));
  }

  async listSegmentTriggers(): Promise<SegmentTriggerRoute[]> {
    const rows = await this.sql.query<{
      workflow: string;
      hash: string;
      segment: string;
      reentry: unknown;
      version: string | null;
      seeding: boolean;
    }>(
      `SELECT r.workflow, r.hash, r.segment, r.reentry, r.version,
         COALESCE(s.seeding_since IS NOT NULL, false) AS seeding
       FROM ${this.t.segmentTrigger} r LEFT JOIN ${this.t.segment} s ON s.id = r.segment`
    );
    return rows.map((row) => ({
      workflow: row.workflow,
      hash: row.hash,
      segment: row.segment,
      seeding: row.seeding ? true : undefined,
      reentry: ReentryIR.parse(asJson(row.reentry)),
      version: row.version ?? undefined,
    }));
  }

  async dueDateTriggers(now: number): Promise<DueDateTrigger[]> {
    // In a transaction, so Hyperdrive answers from the database: a cached read would hand a
    // sweep the cursor of the sweep before it
    const rows = await this.sql.transaction((tx) =>
      tx.query<{
        workflow: string;
        hash: string;
        reentry: unknown;
        version: string | null;
        at: number | string;
        filter: unknown;
        cursor: string | null;
        entered: number;
      }>(
        `SELECT r.workflow, r.hash, r.reentry, r.version, ${MS('r.at')} AS at, r.filter,
           d.cursor, d.entered
         FROM ${this.t.dateTrigger} r
         JOIN ${this.t.dateRun} d ON d.workflow = r.workflow AND d.at = r.at
         WHERE d.finished_at IS NULL AND r.at <= ${TS('$1')}
         ORDER BY r.at, r.workflow`,
        [now]
      )
    );
    return rows.map((row) => ({
      workflow: row.workflow,
      hash: row.hash,
      reentry: ReentryIR.parse(asJson(row.reentry)),
      version: row.version ?? undefined,
      at: Number(row.at),
      filter: row.filter === null ? undefined : ConditionIR.parse(asJson(row.filter)),
      after: row.cursor ?? undefined,
      entered: row.entered,
    }));
  }

  async advanceDateRun(
    run: { workflow: string; at: number; after?: string | undefined },
    progress: {
      after?: string | undefined;
      entered?: number;
      finished?: boolean;
      skipped?: 'missed';
      now: number;
    }
  ): Promise<void> {
    const over = progress.finished === true || progress.skipped !== undefined;
    await this.sql.query(
      // A run ended while its page was being started (a cancel, a deploy) still counts whom the
      // page started; only its cursor and its end stay as they were
      `UPDATE ${this.t.dateRun} SET
         cursor = CASE WHEN finished_at IS NULL THEN COALESCE($3, cursor) ELSE cursor END,
         entered = entered + $4::int,
         finished_at = CASE WHEN finished_at IS NULL AND $5 THEN ${TS('$6')} ELSE finished_at END,
         skipped = CASE WHEN finished_at IS NULL THEN COALESCE($7, skipped) ELSE skipped END
       WHERE workflow = $1 AND at = ${TS('$2')}
         AND (finished_at IS NULL OR $4::int > 0)
         AND cursor IS NOT DISTINCT FROM $8`,
      [
        run.workflow,
        run.at,
        progress.after ?? null,
        progress.entered ?? 0,
        over,
        progress.now,
        progress.skipped ?? null,
        run.after ?? null,
      ]
    );
  }

  launchBroadcast(
    workflow: string,
    revision: BroadcastRevision,
    at: number
  ): Promise<'launched' | 'running' | 'not_deployed' | 'changed' | 'taken'> {
    return this.sql.transaction(async (tx) => {
      await beginReadCommitted(tx);
      // The route's row, locked: a deploy rewriting the routes waits for the launch (and then
      // points the new route at it), or the launch waits for the deploy and finds the new route
      const routes = await tx.query<{ hash: string; at: number | string }>(
        `SELECT hash, ${MS('at')} AS at FROM ${this.t.dateTrigger} WHERE workflow = $1 FOR UPDATE`,
        [workflow]
      );
      const route = routes.at(0);
      if (route === undefined) return 'not_deployed';
      // The audience was counted with this workflow's filter and these segments: the live route
      // and segments must be the same ones (a deploy changes both while holding this row's lock)
      if (route.hash !== revision.hash) return 'changed';
      const ids = Object.keys(revision.segments);
      if (ids.length > 0) {
        const live = await tx.query<{ id: string; hash: string }>(
          `SELECT id, hash FROM ${this.t.segment} WHERE id = ANY($1::text[])`,
          [ids]
        );
        if (
          live.length !== ids.length ||
          live.some(
            (segment) =>
              !Object.hasOwn(revision.segments, segment.id) ||
              revision.segments[segment.id] !== segment.hash
          )
        ) {
          return 'changed';
        }
      }
      // The launch under way is the run the route points at: only that one sends
      const running = await tx.query(
        `SELECT 1 AS x FROM ${this.t.dateRun}
         WHERE workflow = $1 AND at = ${TS('$2')} AND finished_at IS NULL`,
        [workflow, Number(route.at)]
      );
      if (running.length > 0) return 'running';
      // Any other open run is no launch (the route points elsewhere, so it sends nothing): it
      // is closed, so a later deploy cannot point the route back at it
      await tx.query(
        `UPDATE ${this.t.dateRun} SET finished_at = ${TS('$2')}, skipped = 'superseded'
         WHERE workflow = $1 AND finished_at IS NULL`,
        [workflow, Date.now()]
      );
      // The same instant as an earlier launch that was ended before it started anyone (canceled,
      // or ended by a deploy) is launched again; one that sent is kept: a run's time is its
      // identity, and the people it reached are recorded under it
      const written = await tx.query(
        `INSERT INTO ${this.t.dateRun} AS r (workflow, at, cursor, entered, finished_at, skipped)
         VALUES ($1, ${TS('$2')}, NULL, 0, NULL, NULL)
         ON CONFLICT (workflow, at) DO UPDATE SET finished_at = NULL, skipped = NULL, cursor = NULL
           WHERE r.skipped IN ('canceled', 'superseded')
             -- Whom it started is in the ledger: a page cut short by the cancel may not have
             -- counted them yet
             AND NOT EXISTS (SELECT 1 FROM ${this.t.entry} e
             WHERE e.workflow = r.workflow
               AND e.occurrence = '$date:' || (extract(epoch FROM r.at) * 1000)::bigint::text)
         RETURNING r.workflow`,
        [workflow, at]
      );
      if (written.length === 0) return 'taken';
      await tx.query(`UPDATE ${this.t.dateTrigger} SET at = ${TS('$2')} WHERE workflow = $1`, [
        workflow,
        at,
      ]);
      return 'launched';
    });
  }

  async broadcastRuns(workflow: string): Promise<BroadcastRun[]> {
    // In a transaction, so Hyperdrive answers from the database: progress is what is asked for
    const rows = await this.sql.transaction((tx) =>
      tx.query<{
        at: number | string;
        entered: number;
        finished_at: number | string | null;
        skipped: string | null;
      }>(
        `SELECT ${MS('at')} AS at, entered, ${MS('finished_at')} AS finished_at, skipped
         FROM ${this.t.dateRun} WHERE workflow = $1 ORDER BY at DESC`,
        [workflow]
      )
    );
    return rows.map(broadcastRun);
  }

  cancelBroadcast(workflow: string, now: number): Promise<BroadcastRun | undefined> {
    return this.sql.transaction(async (tx) => {
      await beginReadCommitted(tx);
      // The live route, locked as a deploy rewriting it locks it, and only while it is a
      // broadcast: the run it points at is the launch. A date trigger's run (one this process
      // still takes for a broadcast during a rollout) is not touched
      const routes = await tx.query<{ workflow: string }>(
        `SELECT d.workflow FROM ${this.t.dateTrigger} d
         JOIN ${this.t.ir} i ON i.content_hash = d.hash
         WHERE d.workflow = $1 AND i.ir->'trigger'->>'type' = 'broadcast'
         FOR UPDATE OF d`,
        [workflow]
      );
      if (routes.length === 0) return undefined;
      const rows = await tx.query<{
        at: number | string;
        entered: number;
        finished_at: number | string | null;
        skipped: string | null;
      }>(
        `UPDATE ${this.t.dateRun} r SET finished_at = ${TS('$2')}, skipped = 'canceled'
         FROM ${this.t.dateTrigger} d
         WHERE r.workflow = $1 AND d.workflow = r.workflow AND r.at = d.at
           AND r.finished_at IS NULL
         RETURNING ${MS('r.at')} AS at, r.entered, ${MS('r.finished_at')} AS finished_at, r.skipped`,
        [workflow, now]
      );
      const row = rows.at(0);
      return row === undefined ? undefined : broadcastRun(row);
    });
  }

  async putWorkflowIR(workflow: WorkflowIR): Promise<void> {
    await this.sql.query(
      `INSERT INTO ${this.t.ir} (content_hash, ir) VALUES ($1, $2::text::jsonb)
       ON CONFLICT (content_hash) DO UPDATE SET ir = EXCLUDED.ir`,
      [workflow.contentHash, JSON.stringify(workflow)]
    );
  }

  async getWorkflowIR(contentHash: string): Promise<WorkflowIR | undefined> {
    const rows = await this.sql.query<{ ir: unknown }>(
      `SELECT ir FROM ${this.t.ir} WHERE content_hash = $1`,
      [contentHash]
    );
    const row = rows.at(0);
    return row === undefined ? undefined : WorkflowIR.parse(asJson(row.ir));
  }

  async runningPins(): Promise<RunningPin[]> {
    const rows = await this.sql.query<{ workflow: string; hash: string; running: number }>(
      `SELECT workflow, hash, COUNT(*)::int AS running FROM ${this.t.entry}
       WHERE status = 'running' GROUP BY workflow, hash ORDER BY workflow, hash`
    );
    return rows.map((row) => ({
      workflow: row.workflow,
      contentHash: row.hash,
      running: row.running,
    }));
  }

  replaceRoutes(bundle: BundleIR, version?: BundleVersion): Promise<void> {
    return this.sql.transaction(async (tx) => {
      // As launchBroadcast and cancelBroadcast, which lock the routes this rewrites: under a
      // stricter default isolation a deploy racing a launch would fail to serialize
      await beginReadCommitted(tx);
      if (version !== undefined) {
        // Unconditional, unlike replaceRoutesIfNewer: a forced apply wins, and the row must then
        // name the code its routes came from. Leaving it naming a newer version would make that
        // version skip re-applying its own bundle, with these older routes left live.
        await tx.query(
          `INSERT INTO ${this.t.deployment} (scope, version_id, version_created_at, applied_at)
           VALUES ('routes', $1, ${TS('$2')}, ${TS('$3')})
           ON CONFLICT (scope) DO UPDATE SET version_id = EXCLUDED.version_id,
             version_created_at = EXCLUDED.version_created_at, applied_at = EXCLUDED.applied_at`,
          [version.id, version.createdAt, Date.now()]
        );
      }
      await this.swapRoutes(tx, bundle, version?.id);
    });
  }

  async liveBundleVersion(): Promise<BundleVersion | undefined> {
    // In a transaction, so Hyperdrive answers from the database, not from its read cache
    const rows = await this.sql.transaction((tx) =>
      tx.query<{ version_id: string; created_at: number | string }>(
        `SELECT version_id, (extract(epoch FROM version_created_at) * 1000)::double precision AS created_at
         FROM ${this.t.deployment} WHERE scope = 'routes'`
      )
    );
    const row = rows.at(0);
    return row === undefined
      ? undefined
      : { id: row.version_id, createdAt: Number(row.created_at) };
  }

  replaceRoutesIfNewer(bundle: BundleIR, version: BundleVersion): Promise<boolean> {
    return this.sql.transaction(async (tx) => {
      // The claim below relies on it: the loser re-reads the winner's row, as launches do routes
      await beginReadCommitted(tx);
      // The row lock decides between versions applying at once: the loser's WHERE re-reads the
      // winner's committed row and updates nothing
      const claimed = await tx.query(
        `INSERT INTO ${this.t.deployment} AS live (scope, version_id, version_created_at, applied_at)
         VALUES ('routes', $1, ${TS('$2')}, ${TS('$3')})
         ON CONFLICT (scope) DO UPDATE SET version_id = EXCLUDED.version_id,
           version_created_at = EXCLUDED.version_created_at, applied_at = EXCLUDED.applied_at
         WHERE live.version_created_at < EXCLUDED.version_created_at
         RETURNING scope`,
        [version.id, version.createdAt, Date.now()]
      );
      if (claimed.length === 0) return false;
      await this.swapRoutes(tx, bundle, version.id);
      return true;
    });
  }

  /** `version`: the code version applying the bundle, kept on every route it writes. */
  private async swapRoutes(tx: SqlClientLike, bundle: BundleIR, version?: string): Promise<void> {
    await tx.query(`DELETE FROM ${this.t.trigger}`);
    await tx.query(`DELETE FROM ${this.t.segmentTrigger}`);
    // The broadcasts live until now: only a launch of one of them is kept by the routes below
    // With the audience each one's launch was confirmed with (its filter, as the route has it)
    const broadcasts = new Map(
      (
        await tx.query<{ workflow: string; filter: string | null }>(
          `DELETE FROM ${this.t.dateTrigger} d USING ${this.t.ir} i
           WHERE i.content_hash = d.hash AND i.ir->'trigger'->>'type' = 'broadcast'
           RETURNING d.workflow, d.filter::text AS filter`
        )
      ).map((row) => [row.workflow, row.filter])
    );
    await tx.query(`DELETE FROM ${this.t.dateTrigger}`);
    const before = new Map(
      (
        await tx.query<{
          id: string;
          hash: string;
          since: number | string | null;
          cursor: string | null;
        }>(
          `SELECT id, hash, ${MS('seeding_since')} AS since, seed_cursor AS cursor FROM ${this.t.segment}`
        )
      ).map((row) => [row.id, row])
    );
    await tx.query(`DELETE FROM ${this.t.segment}`);
    // A segment that is new, or whose members may differ from the recorded ones (its condition
    // changed, or that of a segment it is built on), is seeded again: the sweep records who is in
    // it without starting a journey for anyone. One that is as it was keeps its state, seeding
    // and its cursor included — every version redeploys the bundle, and that must not start it over.
    const reseeded = changedSegments(bundle.segments, before);
    const now = Date.now();
    for (const segment of bundle.segments) {
      const previous = before.get(segment.id);
      const kept = previous?.since ?? null;
      const reseed = reseeded.has(segment.id);
      const since = reseed ? now : kept === null ? null : Number(kept);
      await tx.query(
        `INSERT INTO ${this.t.segment} (id, condition, hash, seeding_since, seed_cursor)
         VALUES ($1, $2::text::jsonb, $3, ${TS('$4')}, $5)`,
        [
          segment.id,
          JSON.stringify(segment.condition),
          segment.contentHash,
          since,
          reseed ? null : (previous?.cursor ?? null),
        ]
      );
    }
    // A segment no longer deployed is no longer looked at again
    await tx.query(
      `DELETE FROM ${this.t.segmentState} st
       WHERE NOT EXISTS (SELECT 1 FROM ${this.t.segment} s WHERE s.id = st.segment)`
    );
    for (const workflow of bundle.workflows) {
      // A draft, stopped or archived workflow keeps its IR (its journeys still run on it) but
      // gets no route, so nothing starts it. A date trigger's run is not written either: a time
      // that passes while it is stopped is recorded as past once it runs again, unless a running
      // deploy wrote the run before — then it is a late sweep's (run within the grace period,
      // missed after it)
      if (workflow.status !== undefined) continue;
      if (workflow.trigger.type === 'event') {
        await tx.query(
          `INSERT INTO ${this.t.trigger} (workflow, hash, event, "where", filter, visitors, reentry, version) VALUES ($1, $2, $3, $4::text::jsonb, $5::text::jsonb, $6, $7::text::jsonb, $8)`,
          [
            workflow.id,
            workflow.contentHash,
            workflow.trigger.event,
            workflow.trigger.where === undefined ? null : JSON.stringify(workflow.trigger.where),
            workflow.trigger.filter === undefined ? null : JSON.stringify(workflow.trigger.filter),
            workflow.trigger.visitors === true,
            JSON.stringify(workflow.reentry),
            version ?? null,
          ]
        );
      } else if (workflow.trigger.type === 'date') {
        const at = dateTimeMs(workflow.trigger.at);
        // Hand-built IR: the DSL refuses a time that is not one
        if (at === undefined) {
          throw new Error(
            `workflow '${workflow.id}': date trigger '${workflow.trigger.at}' is not 'YYYY-MM-DD HH:mm:ss'`
          );
        }
        await tx.query(
          `INSERT INTO ${this.t.dateTrigger} (workflow, hash, reentry, at, filter, version) VALUES ($1, $2, $3::text::jsonb, ${TS('$4')}, $5::text::jsonb, $6)`,
          [
            workflow.id,
            workflow.contentHash,
            JSON.stringify(workflow.reentry),
            at,
            workflow.trigger.filter === undefined ? null : JSON.stringify(workflow.trigger.filter),
            version ?? null,
          ]
        );
        // The run exists from the first deploy that carries this (workflow, time), and is never
        // written again: a later deploy neither repeats a time that ran nor cancels one that is
        // due. A time already past when first deployed is recorded as over — a workflow whose
        // date went by must not fire because its code shipped late.
        await tx.query(
          `INSERT INTO ${this.t.dateRun} (workflow, at, cursor, entered, finished_at, skipped)
           SELECT $1, ${TS('$2')}, NULL, 0,
             CASE WHEN $2::double precision <= $3::double precision THEN ${TS('$3')} END,
             CASE WHEN $2::double precision <= $3::double precision THEN 'past' END
           ON CONFLICT DO NOTHING`,
          [workflow.id, at, now]
        );
      } else if (workflow.trigger.type === 'broadcast') {
        // A broadcast's route points at its launch under way, so a deploy while it is scheduled
        // or sending keeps it going; with none, at a time no run has, so nothing is due. No run
        // is written here: deploying sends nothing, a launch does (launchBroadcast). A run left
        // by what the workflow was before (a date trigger's, or a launch of a broadcast that was
        // stopped or taken out) is not a launch of this one: it is closed, so it sends nothing
        // A launch was confirmed for an audience: a deploy that changes it (the filter, or a
        // segment the filter reads, directly or not) ends the launch, scheduled or sending, so
        // no page goes to an audience nobody confirmed. It is launched again with the new count;
        // as after a cancel, that reaches again whom it reached unless `reentry` says `never`.
        // Its content may change without either
        const filter =
          workflow.trigger.filter === undefined ? null : JSON.stringify(workflow.trigger.filter);
        let audienceChanged = false;
        if (broadcasts.has(workflow.id)) {
          const [same] = await tx.query<{ same: boolean }>(
            `SELECT $1::jsonb IS NOT DISTINCT FROM $2::text::jsonb AS same`,
            [broadcasts.get(workflow.id) ?? null, filter]
          );
          audienceChanged =
            !(same?.same ?? false) ||
            (workflow.trigger.filter !== undefined &&
              // `reseeded` holds a segment built on a changed one as well
              segmentsNamed(workflow.trigger.filter).some((id) => reseeded.has(id)));
        }
        if (!broadcasts.has(workflow.id)) {
          await tx.query(
            `UPDATE ${this.t.dateRun} SET finished_at = ${TS('$2')}, skipped = 'superseded'
             WHERE workflow = $1 AND finished_at IS NULL`,
            [workflow.id, now]
          );
        } else if (audienceChanged) {
          await tx.query(
            `UPDATE ${this.t.dateRun} SET finished_at = ${TS('$2')}, skipped = 'superseded'
             WHERE workflow = $1 AND finished_at IS NULL`,
            [workflow.id, now]
          );
        }
        await tx.query(
          `INSERT INTO ${this.t.dateTrigger} (workflow, hash, reentry, at, filter, version)
           VALUES ($1, $2, $3::text::jsonb,
             coalesce(
               (SELECT at FROM ${this.t.dateRun}
                WHERE workflow = $1 AND finished_at IS NULL ORDER BY at DESC LIMIT 1),
               to_timestamp(0)),
             $4::text::jsonb, $5)`,
          [
            workflow.id,
            workflow.contentHash,
            JSON.stringify(workflow.reentry),
            workflow.trigger.filter === undefined ? null : JSON.stringify(workflow.trigger.filter),
            version ?? null,
          ]
        );
      } else if (workflow.trigger.type === 'segment') {
        await tx.query(
          `INSERT INTO ${this.t.segmentTrigger} (workflow, hash, segment, reentry, version) VALUES ($1, $2, $3, $4::text::jsonb, $5)`,
          [
            workflow.id,
            workflow.contentHash,
            workflow.trigger.segment,
            JSON.stringify(workflow.reentry),
            version ?? null,
          ]
        );
      }
    }
    // A broadcast that was live and is no longer (stopped, drafted, taken out, or another kind of
    // workflow now) has no route, so its launch would sit open with nothing to send it: it ends
    // here, as a deploy ended it. A run a date trigger's route points at now is that trigger's
    const routed = new Set(
      bundle.workflows
        .filter((w) => w.status === undefined && w.trigger.type === 'broadcast')
        .map((w) => w.id)
    );
    const gone = [...broadcasts.keys()].filter((id) => !routed.has(id));
    if (gone.length > 0) {
      await tx.query(
        `UPDATE ${this.t.dateRun} r SET finished_at = ${TS('$2')}, skipped = 'superseded'
         WHERE r.workflow = ANY($1::text[]) AND r.finished_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM ${this.t.dateTrigger} d
                           WHERE d.workflow = r.workflow AND d.at = r.at)`,
        [gone, now]
      );
    }
    // Drop orphaned pending segment starts whose (segment, workflow) trigger is no longer deployed
    await tx.query(
      `DELETE FROM ${this.t.segmentStart} s
       WHERE NOT EXISTS (
         SELECT 1 FROM ${this.t.segmentTrigger} t
         WHERE t.segment = s.segment AND t.workflow = s.workflow
       )`
    );
  }

  async enterJourney(entry: EntryInput): Promise<EntryOutcome> {
    const { execution } = entry;
    // One transaction under the user's lock: the claim (or reclaim) and the start it owes commit
    // together — a crash between them would leave a running entry no retry could ever start —
    // and before or after an erasure of the user, never astride it
    return this.sql.transaction(async (tx) => {
      await this.lockUser(tx, entry.subject);
      const outcome = await this.claimEntry(tx, entry);
      if ((outcome === 'entered' || outcome === 'reclaimed') && execution !== undefined) {
        await this.recordStart(tx, entry, execution);
      }
      return outcome;
    });
  }

  private async claimEntry(sql: SqlClientLike, entry: EntryInput): Promise<EntryOutcome> {
    // Every read and write below runs under the user's lock (enterJourney), so the policy is
    // decided on rows no concurrent attempt can change: two racing attempts are admitted exactly
    // as they would be one after the other.
    const claimedAt = Date.now();
    const { workflow, subject, occurrence, reentry } = entry;

    // The same occurrence again (a redelivered event, a retried segment start): never a second
    // entry, in any mode. Its row is taken over only when it records an instance that died.
    const same = await sql.query<{ instance_id: string; status: string }>(
      `SELECT instance_id, status FROM ${this.t.entry}
       WHERE workflow = $1 AND subject_id = $2 AND occurrence = $3`,
      [workflow, subject, occurrence]
    );
    const previous = same.at(0);
    if (previous !== undefined) {
      if (previous.status !== 'failed') return 'duplicate';
      return this.reclaimEntry(sql, entry, previous.instance_id, claimedAt);
    }

    // A new occurrence: the policy, on the user's other entries of the workflow. A 'failed' one
    // records an outage, not a journey: it neither blocks nor starts a cooldown.
    const cooldownMs = reentry.mode === 'never' ? 0 : (reentry.cooldown?.ms ?? 0);
    const [{ live, running, cooling }] = await sql.query<{
      live: number;
      running: number;
      cooling: number;
    }>(
      `SELECT count(*) FILTER (WHERE status <> 'failed')::int AS live,
         count(*) FILTER (WHERE status = 'running')::int AS running,
         count(*) FILTER (WHERE status <> 'failed'
           AND ts > ${TS('$3')} - $4::double precision * interval '1 millisecond')::int AS cooling
       FROM ${this.t.entry} WHERE workflow = $1 AND subject_id = $2`,
      [workflow, subject, entry.ts, cooldownMs]
    );
    const refused =
      reentry.mode === 'never'
        ? live > 0
        : (reentry.mode === 'after_exit' && running > 0) || (cooldownMs > 0 && cooling > 0);
    if (refused) {
      // A tombstone outranks the policy: the caller must learn the user is erased
      await this.refuseIfErased(sql, subject);
      return 'refused';
    }

    const inserted = await sql.query(
      `INSERT INTO ${this.t.entry} (workflow, subject_id, instance_id, occurrence, hash, status, ts, claimed_at)
       SELECT $1, $2, $3, $4, $5, 'running', ${TS('$6')}, ${TS('$7')} ${this.notErased('$2')}
       RETURNING instance_id`,
      [workflow, subject, entry.instanceId, occurrence, entry.hash, entry.ts, claimedAt]
    );
    if (inserted.length > 0) return 'entered';
    // Refused: erased, or merged into a user since the caller resolved them
    await this.refuseIfErased(sql, subject);
    throw new UserErasedError(subject);
  }

  /**
   * Take over the occurrence's row of a dead instance rather than losing the occurrence over one
   * outage (the unique key leaves no room for a second row). The status test is inside the
   * UPDATE, as a second guard beside the lock; the only other way it matches nothing is the
   * tombstone. The reclaim is a new
   * attempt: it starts unadmitted, even under the same instance id, so the previous attempt's
   * admission is not inherited (`runningInstances` would report a runner that has not been
   * created yet).
   */
  private async reclaimEntry(
    sql: SqlClientLike,
    entry: EntryInput,
    instanceId: string,
    claimedAt: number
  ): Promise<EntryOutcome> {
    const claimed = await sql.query(
      `UPDATE ${this.t.entry} SET instance_id = $1, occurrence = $2, hash = $3, status = 'running',
         ts = ${TS('$4')}, admitted_at = NULL, claimed_at = ${TS('$5')}
       WHERE instance_id = $6 AND status = 'failed'
         AND NOT EXISTS (SELECT 1 FROM ${this.t.erasure} WHERE subject_id = $7)
       RETURNING instance_id`,
      [
        entry.instanceId,
        entry.occurrence,
        entry.hash,
        entry.ts,
        claimedAt,
        instanceId,
        entry.subject,
      ]
    );
    if (claimed.length > 0) return 'reclaimed';
    await this.refuseIfErased(sql, entry.subject);
    throw new UserErasedError(entry.subject);
  }

  /**
   * Only an entry this call claimed records a start, so a row already there is a previous
   * attempt's — a failed entry reclaimed under the same instance id (an event replayed with its
   * ts). It is replaced whole: the new attempt's name and payload, nothing submitted yet.
   */
  private async recordStart(
    tx: SqlClientLike,
    entry: EntryInput,
    execution: ExecutionStart
  ): Promise<void> {
    const rows = await tx.query(
      `INSERT INTO ${this.t.execution} (instance_id, workflow, subject_id, name, target, input, created_at, generation)
       SELECT $1, $2, $3, $4, $5, $6, ${TS('$7')}, 0 ${this.notErased('$3')}
       ON CONFLICT (instance_id) DO UPDATE SET
         name = EXCLUDED.name, target = EXCLUDED.target, input = EXCLUDED.input,
         created_at = EXCLUDED.created_at, generation = 0, submitted_at = NULL, arn = NULL,
         unresolved_at = NULL, callback_id = NULL, deadline_at = NULL, checked_at = NULL,
         stopped_at = NULL
       RETURNING instance_id`,
      [
        entry.instanceId,
        entry.workflow,
        entry.subject,
        execution.name,
        execution.target,
        execution.input,
        // The start's own age (the retry budget), not the event's ts, which the producer chose
        Date.now(),
      ]
    );
    // Refused between the claim and this: the throw rolls the claimed entry back with it
    if (rows.length === 0) {
      await this.refuseIfErased(tx, entry.subject);
      throw new UserErasedError(entry.subject);
    }
  }

  async removeEntry(instanceId: string): Promise<void> {
    await this.sql.query(`DELETE FROM ${this.t.entry} WHERE instance_id = $1`, [instanceId]);
  }

  async getEntry(
    workflow: string,
    subject: string,
    occurrence: string
  ): Promise<EntryState | undefined> {
    // In a transaction, so Hyperdrive answers from the database: the caller decides whether a
    // start is lost on this read, and a cached row could still show an admission as missing
    const rows = await this.sql.transaction((tx) =>
      tx.query<{ instance_id: string; status: string; admitted: boolean }>(
        `SELECT instance_id, status, admitted_at IS NOT NULL AS admitted
         FROM ${this.t.entry} WHERE workflow = $1 AND subject_id = $2 AND occurrence = $3`,
        [workflow, subject, occurrence]
      )
    );
    const row = rows.at(0);
    return row === undefined
      ? undefined
      : { instanceId: row.instance_id, status: row.status, admitted: row.admitted };
  }

  async unadmittedEntries(claimedBefore: number, limit: number): Promise<UnadmittedEntry[]> {
    // Rows from before claimed_at existed fall back to ts: older than any real claim, they are
    // exactly the entries a crash may have stranded
    const rows = await this.sql.query<{
      instance_id: string;
      workflow: string;
      subject_id: string;
    }>(
      `SELECT instance_id, workflow, subject_id FROM ${this.t.entry}
       WHERE admitted_at IS NULL AND status = 'running'
         AND COALESCE(claimed_at, ts) < ${TS('$1')}
       ORDER BY COALESCE(claimed_at, ts) LIMIT $2`,
      [claimedBefore, limit]
    );
    return rows.map((row) => ({
      instanceId: row.instance_id,
      workflow: row.workflow,
      subject: row.subject_id,
    }));
  }

  async failUnadmittedEntry(instanceId: string): Promise<boolean> {
    // Conditional on the same state the caller saw: a runner that admitted itself meanwhile, or a
    // reclaim under a new instance id, leaves the row alone
    const rows = await this.sql.query(
      `UPDATE ${this.t.entry} SET status = 'failed'
       WHERE instance_id = $1 AND status = 'running' AND admitted_at IS NULL
       RETURNING instance_id`,
      [instanceId]
    );
    return rows.length > 0;
  }

  async admittedEntries(admittedBefore: number, limit: number): Promise<AdmittedEntry[]> {
    // random(): a sample, not the oldest — see the interface
    const rows = await this.sql.query<{
      instance_id: string;
      workflow: string;
      subject_id: string;
    }>(
      `SELECT instance_id, workflow, subject_id FROM ${this.t.entry}
       WHERE status = 'running' AND admitted_at < ${TS('$1')}
       ORDER BY random() LIMIT $2`,
      [admittedBefore, limit]
    );
    return rows.map((row) => ({
      instanceId: row.instance_id,
      workflow: row.workflow,
      subject: row.subject_id,
    }));
  }

  async failAdmittedEntry(instanceId: string): Promise<boolean> {
    // Conditional on the same state the caller saw: a run that finalized between the caller's
    // read and its platform lookup, or a reclaim under a new instance id, leaves the row alone
    const rows = await this.sql.query(
      `UPDATE ${this.t.entry} SET status = 'failed'
       WHERE instance_id = $1 AND status = 'running' AND admitted_at IS NOT NULL
       RETURNING instance_id`,
      [instanceId]
    );
    return rows.length > 0;
  }

  async setEntryStatus(instanceId: string, status: string): Promise<void> {
    await this.sql.query(`UPDATE ${this.t.entry} SET status = $1 WHERE instance_id = $2`, [
      status,
      instanceId,
    ]);
  }

  async findWakeHandles(subject: string, event: string): Promise<string[]> {
    const rows = await this.sql.query<{ handle: string }>(
      `SELECT DISTINCT wake_handle AS handle FROM ${this.t.subscription} WHERE subject_id = $1 AND event = $2`,
      [subject, event]
    );
    return rows.map((row) => row.handle);
  }

  async subscribe(
    handle: string,
    subject: string,
    events: readonly string[],
    ts: number
  ): Promise<void> {
    // One locked transaction for the call's registrations: all of them, or none
    await this.sql.transaction(async (tx) => {
      await this.lockUser(tx, subject);
      let skipped = false;
      for (const event of events) {
        const rows = await tx.query(
          `INSERT INTO ${this.t.subscription} (subject_id, event, wake_handle, ts)
           SELECT $1, $2, $3, ${TS('$4')} ${this.notErased('$1')}
           ON CONFLICT DO NOTHING RETURNING event`,
          [subject, event, handle, ts]
        );
        if (rows.length === 0) skipped = true;
      }
      // A registration already there, or refused: one read tells which
      if (skipped) await this.refuseIfErased(tx, subject);
    });
  }

  async unsubscribe(handle: string): Promise<void> {
    await this.sql.query(`DELETE FROM ${this.t.subscription} WHERE wake_handle = $1`, [handle]);
  }
}

interface ExecutionRow {
  instance_id: string;
  workflow: string;
  subject_id: string;
  name: string;
  target: string;
  input: string;
  // float8 comes back as a number from most drivers, as a string from some
  created_at: number | string;
  submitted_at: number | string | null;
  arn: string | null;
  unresolved_at: number | string | null;
  callback_id: string | null;
  generation: number | string;
  deadline_at: number | string | null;
  checked_at: number | string | null;
  stopped_at: number | string | null;
}

const PLAIN_COLUMNS = ['instance_id', 'workflow', 'subject_id', 'name', 'target', 'input', 'arn'];
const MORE_PLAIN = ['callback_id', 'generation'];
const TIME_COLUMNS = [
  'created_at',
  'submitted_at',
  'unresolved_at',
  'deadline_at',
  'checked_at',
  'stopped_at',
];

/** The execution columns, timestamps as epoch ms; `alias` qualifies them in a join. */
function executionColumns(alias = ''): string {
  const q = alias === '' ? '' : `${alias}.`;
  return [
    ...[...PLAIN_COLUMNS, ...MORE_PLAIN].map((column) => `${q}${column}`),
    ...TIME_COLUMNS.map(
      (column) => `(extract(epoch from ${q}${column}) * 1000)::double precision AS ${column}`
    ),
  ].join(', ');
}

const optional = <T>(value: T | null): T | undefined => value ?? undefined;
const ms = (value: number | string | null): number | undefined =>
  value === null ? undefined : Number(value);

function toRecord(row: ExecutionRow): ExecutionRecord {
  return {
    instanceId: row.instance_id,
    workflow: row.workflow,
    subject: row.subject_id,
    name: row.name,
    target: row.target,
    input: row.input,
    createdAt: Number(row.created_at),
    submittedAt: ms(row.submitted_at),
    arn: optional(row.arn),
    unresolvedAt: ms(row.unresolved_at),
    callbackId: optional(row.callback_id),
    generation: Number(row.generation),
    deadlineAt: ms(row.deadline_at),
    checkedAt: ms(row.checked_at),
    stoppedAt: ms(row.stopped_at),
  };
}

/** The execution table (tables.ts): starts to confirm, and the callback each wait parks on. */
class PostgresExecutions implements ExecutionRegistry {
  constructor(
    private readonly sql: SqlClientLike,
    private readonly table: string,
    private readonly entry: string
  ) {}

  async get(instanceId: string): Promise<ExecutionRecord | undefined> {
    const rows = await this.sql.query<ExecutionRow>(
      `SELECT ${executionColumns()} FROM ${this.table} WHERE instance_id = $1`,
      [instanceId]
    );
    return rows.length === 0 ? undefined : toRecord(rows[0]);
  }

  async pendingStarts(filter: {
    workflow?: string;
    subject?: string;
    createdBefore?: number;
    limit: number;
  }): Promise<ExecutionRecord[]> {
    const where = ['x.submitted_at IS NULL', 'x.unresolved_at IS NULL', "e.status = 'running'"];
    const params: unknown[] = [];
    if (filter.workflow !== undefined) {
      params.push(filter.workflow);
      where.push(`x.workflow = $${params.length}`);
    }
    if (filter.subject !== undefined) {
      params.push(filter.subject);
      where.push(`x.subject_id = $${params.length}`);
    }
    if (filter.createdBefore !== undefined) {
      params.push(filter.createdBefore);
      where.push(`x.created_at < ${TS(`$${params.length}`)}`);
    }
    params.push(filter.limit);
    // Only the start the entry still names: a reclaimed entry's old start is history
    const rows = await this.sql.query<ExecutionRow>(
      `SELECT ${executionColumns('x')}
       FROM ${this.table} x JOIN ${this.entry} e ON e.instance_id = x.instance_id
       WHERE ${where.join(' AND ')} ORDER BY x.created_at LIMIT $${params.length}`,
      params
    );
    return rows.map(toRecord);
  }

  async markSubmitted(instanceId: string, arn: string | undefined, at: number): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.table} SET submitted_at = COALESCE(submitted_at, ${TS('$2')}), arn = COALESCE($3, arn) WHERE instance_id = $1`,
      [instanceId, at, arn ?? null]
    );
  }

  async markUnresolved(instanceId: string, at: number): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.table} SET unresolved_at = ${TS('$2')} WHERE instance_id = $1 AND submitted_at IS NULL`,
      [instanceId, at]
    );
  }

  async setArn(instanceId: string, arn: string): Promise<void> {
    await this.sql.query(`UPDATE ${this.table} SET arn = $2 WHERE instance_id = $1`, [
      instanceId,
      arn,
    ]);
  }

  async armCallback(
    instanceId: string,
    callback: { id: string; generation: number; deadlineAt?: number | undefined }
  ): Promise<boolean> {
    // The generation test is inside the UPDATE: a retried arm of an older wait cannot overwrite
    // the callback a newer one parks on
    const rows = await this.sql.query(
      `UPDATE ${this.table} SET callback_id = $2, generation = $3,
         deadline_at = CASE WHEN $4::double precision IS NULL THEN NULL ELSE ${TS('$4')} END
       WHERE instance_id = $1 AND generation <= $3 RETURNING instance_id`,
      [instanceId, callback.id, callback.generation, callback.deadlineAt ?? null]
    );
    return rows.length > 0;
  }

  async clearCallback(instanceId: string, generation: number): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.table} SET callback_id = NULL, deadline_at = NULL WHERE instance_id = $1 AND generation = $2`,
      [instanceId, generation]
    );
  }

  async toReconcile(limit: number, checkedBefore: number): Promise<ExecutionRecord[]> {
    const rows = await this.sql.query<ExecutionRow>(
      `SELECT ${executionColumns('x')}
       FROM ${this.table} x JOIN ${this.entry} e ON e.instance_id = x.instance_id
       WHERE e.status = 'running' AND x.submitted_at IS NOT NULL
         AND (x.checked_at IS NULL OR x.checked_at < ${TS('$1')})
       ORDER BY x.checked_at NULLS FIRST LIMIT $2`,
      [checkedBefore, limit]
    );
    return rows.map(toRecord);
  }

  async markStopped(instanceId: string, at: number): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.table} SET stopped_at = COALESCE(stopped_at, ${TS('$2')}) WHERE instance_id = $1`,
      [instanceId, at]
    );
  }

  async markChecked(instanceId: string, at: number): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.table} SET checked_at = ${TS('$2')} WHERE instance_id = $1`,
      [instanceId, at]
    );
  }
}

/**
 * The segments of a bundle whose membership has to be established again: those not deployed
 * before, those whose condition changed, and those built on one of either (a segment names the
 * segments it uses by id, so its own hash does not move when theirs do).
 */
function changedSegments(
  segments: BundleIR['segments'],
  before: ReadonlyMap<string, { hash: string }>
): Set<string> {
  const changed = new Set(
    segments
      .filter((segment) => before.get(segment.id)?.hash !== segment.contentHash)
      .map((segment) => segment.id)
  );
  const uses = new Map(segments.map((segment) => [segment.id, segmentsNamed(segment.condition)]));
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, named] of uses) {
      if (changed.has(id) || !named.some((name) => changed.has(name))) continue;
      changed.add(id);
      grew = true;
    }
  }
  return changed;
}

function segmentsNamed(condition: ConditionIR): string[] {
  switch (condition.type) {
    case 'and':
    case 'or':
      return condition.conditions.flatMap(segmentsNamed);
    case 'not':
      return segmentsNamed(condition.condition);
    case 'segment':
      return [condition.segment];
    default:
      return [];
  }
}

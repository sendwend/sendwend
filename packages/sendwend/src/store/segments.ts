import {
  type CompiledCondition,
  ConditionCompileError,
  compileCondition,
} from '../condition/compile';
import { scaleCondition } from '../engine/time-scale';
import { ConditionIR } from '../ir';
import type { SqlClientLike } from './sql';
import type { TableKey } from './tables';
import { beginReadCommitted } from './user-lock';

/**
 * The segment engine: who is in each deployed segment, kept by one SQL statement.
 *
 * Every change of membership goes through `transition`, one statement over a set of (segment,
 * user) pairs. It evaluates each pair's condition (compiled by `condition/compile.ts`, the only
 * evaluator), then in the same snapshot:
 *
 * - enters whoever holds and is not a member: a membership with an occurrence id of its own, and
 *   for a live segment one owed start per workflow routed from it (`segment_start`, the outbox);
 * - removes whoever no longer holds, with the starts that entry still owed (matched by
 *   occurrence, so a late confirmation can never cross off the next entry's start);
 * - records when each pair must be looked at again (`segment_state.recheck_at`): the time the
 *   condition can change by the clock alone, or no row when it cannot.
 *
 * The statement runs in a transaction that holds the advisory lock of every user it names, taken
 * first in its own statement and in sorted order: the same lock every other write about a user
 * takes (user-lock.ts). So the facts a verdict is reached on cannot change before it is written,
 * and two evaluations of one user run one after the other. There is nothing to check afterwards.
 *
 * Three callers, one statement:
 * - a write (an event, a profile merge, a device, an opt-out): the segments whose condition reads
 *   what was written, and every segment for a user never evaluated before (a "never did X"
 *   segment has no write to wait for);
 * - the sweep: the pairs whose `recheck_at` has come;
 * - seeding: a new or changed segment over every known user, a batch at a time, starting
 *   nothing until it is done (whoever matches was already in it, for all anyone can tell).
 */

/** A start an entry owes, run after the transaction that recorded it commits. */
export interface OwedStart {
  segment: string;
  workflow: string;
  subject: string;
  /** The entry's occurrence id: the same on every retry, a new one on the next entry. */
  occurrence: string;
  /** When the membership began, epoch ms. */
  since: number;
}

/** What a write changed, for deciding which segments it can move. */
export interface SegmentChanges {
  events?: readonly string[] | undefined;
  properties?: readonly string[] | 'all' | undefined;
  channels?: readonly string[] | undefined;
  devices?: boolean | undefined;
  /** Every segment (an anonymous subject's history merged into a user). */
  all?: boolean | undefined;
}

export interface TransitionResult {
  owed: OwedStart[];
  entered: number;
  left: number;
}

/** How long an owed start waits before the sweep retries it: the write that owed it tries first. */
export const START_RETRY_MS = 60_000;
/** Users one transaction locks and evaluates. */
export const SEGMENT_BATCH = 128;

interface Program {
  fingerprint: string;
  /** Every deployed segment's condition, for a condition that names one. */
  definitions: ReadonlyMap<string, ConditionIR>;
  ids: string[];
  /** Segments by what they read. */
  byEvent: Map<string, string[]>;
  byProperty: Map<string, string[]>;
  byChannel: Map<string, string[]>;
  onDevices: string[];
  /** The transition statement and its fixed parameters ($4 on). */
  statement: string;
  params: unknown[];
}

/** Compiled programs by schema and fingerprint: a Worker builds a store per request. */
const programs = new Map<string, Program>();

function add(map: Map<string, string[]>, key: string, id: string): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [id]);
  else list.push(id);
}

const TS = (param: string) => `to_timestamp(${param}::double precision / 1000)`;
const MS = (column: string) => `(extract(epoch FROM ${column}) * 1000)::double precision`;

export class SegmentEngine {
  constructor(
    private readonly sql: SqlClientLike,
    private readonly t: Record<TableKey, string>,
    private readonly schema: string,
    /** Fast-forward: every window of every segment divided by this (engine/time-scale.ts). */
    private readonly scale = 1
  ) {}

  /** The same engine with its segments' windows scaled by `factor`: what fast-forward runs. */
  scaled(factor: number): SegmentEngine {
    if (!(factor > 0) || factor === 1) return this;
    return new SegmentEngine(this.sql, this.t, this.schema, factor);
  }

  /** The deployed segments, compiled. One query; compiled again only when a deploy changed them. */
  private async program(sql: SqlClientLike = this.sql): Promise<Program> {
    const rows = await sql.query<{ id: string; hash: string; condition: unknown }>(
      `SELECT id, hash, condition FROM ${this.t.segment} ORDER BY id`
    );
    const fingerprint = `${this.schema}\u0000${String(this.scale)}\u0000${rows.map((row) => `${row.id}\u0000${row.hash}`).join('\u0000')}`;
    const cached = programs.get(fingerprint);
    if (cached !== undefined) return cached;
    const definitions = new Map(
      rows.map((row) => {
        const condition = ConditionIR.parse(
          typeof row.condition === 'string' ? JSON.parse(row.condition) : row.condition
        );
        return [row.id, this.scale === 1 ? condition : scaleCondition(condition, this.scale)];
      })
    );
    const program = this.compile(fingerprint, definitions);
    if (programs.size > 32) programs.clear();
    programs.set(fingerprint, program);
    return program;
  }

  private compile(fingerprint: string, definitions: ReadonlyMap<string, ConditionIR>): Program {
    // $1 pairs, $2 now, $3 the retry delay
    const params: unknown[] = [];
    const bind = (value: unknown) => {
      params.push(value);
      return `$${String(params.length + 3)}`;
    };
    const compiled: { id: string; key: string; condition: CompiledCondition }[] = [];
    const program: Omit<Program, 'statement' | 'params'> = {
      fingerprint,
      definitions,
      ids: [],
      byEvent: new Map(),
      byProperty: new Map(),
      byChannel: new Map(),
      onDevices: [],
    };
    for (const [id, condition] of definitions) {
      let result: CompiledCondition;
      try {
        result = compileCondition(condition, {
          tables: { event: this.t.event, suppression: this.t.suppression, device: this.t.device },
          subjectColumn: 'subject_id',
          subject: 'pair.subject_id',
          userId: 'uid.value',
          props: 'prof.props',
          now: TS('$2'),
          segments: definitions,
          bind,
        });
      } catch (error) {
        // A deploy refuses these (compileBundle); a row written by other means is left out
        if (!(error instanceof ConditionCompileError)) throw error;
        console.error(`[workflow] segment ${id} is not evaluated: ${error.message}`);
        continue;
      }
      program.ids.push(id);
      const { dependencies } = result;
      for (const event of dependencies.events) add(program.byEvent, event, id);
      for (const property of dependencies.properties) add(program.byProperty, property, id);
      for (const channel of dependencies.channels) add(program.byChannel, channel, id);
      if (dependencies.devices) program.onDevices.push(id);
      compiled.push({ id, key: bind(id), condition: result });
    }
    const whens = (pick: (c: CompiledCondition) => string) =>
      compiled.map(({ key, condition }) => `WHEN ${key}::text THEN ${pick(condition)}`).join(' ');
    const holds =
      compiled.length === 0
        ? 'FALSE'
        : `CASE pair.segment ${whens((c) => c.predicate)} ELSE FALSE END`;
    const recheck =
      compiled.length === 0
        ? 'NULL::timestamptz'
        : `CASE pair.segment ${whens((c) => c.nextCheckAt)} END`;
    const t = this.t;
    const now = TS('$2');
    const statement = `WITH pair AS MATERIALIZED (
        SELECT DISTINCT p.segment, p.subject_id
        FROM jsonb_to_recordset($1::text::jsonb) AS p(segment text, subject_id text, if_new boolean)
        -- Segments are about users: an anonymous subject is in none until they sign in
        JOIN ${t.subject} subj ON subj.id = p.subject_id AND subj.kind = 'user'
        WHERE NOT EXISTS (SELECT 1 FROM ${t.erasure} e WHERE e.subject_id = p.subject_id)
          -- One condition inside the subquery, not an OR around it: an OR stops it being an anti
          -- join, and Postgres then hashed all of segment_subject on every write
          AND NOT EXISTS (
            SELECT 1 FROM ${t.segmentSubject} ss WHERE p.if_new AND ss.subject_id = p.subject_id)
      ),
      verdict AS MATERIALIZED (
        SELECT pair.segment, pair.subject_id, ${holds} AS holds, ${recheck} AS recheck_at
        FROM pair
        LEFT JOIN ${t.profile} prof ON prof.subject_id = pair.subject_id
        LEFT JOIN ${t.identity} uid ON uid.subject_id = pair.subject_id AND uid.kind = 'user'
      ),
      seen AS (
        INSERT INTO ${t.segmentSubject} (subject_id, ts)
        SELECT DISTINCT subject_id, ${now} FROM pair
        ON CONFLICT (subject_id) DO NOTHING
      ),
      entered AS (
        INSERT INTO ${t.segmentMember} (segment, subject_id, ts, occurrence)
        SELECT v.segment, v.subject_id, ${now}, gen_random_uuid()::text FROM verdict v
        WHERE v.holds AND NOT EXISTS (
          SELECT 1 FROM ${t.segmentMember} m WHERE m.segment = v.segment AND m.subject_id = v.subject_id)
        ON CONFLICT DO NOTHING
        RETURNING segment, subject_id, occurrence, ts
      ),
      owed AS (
        INSERT INTO ${t.segmentStart} (occurrence, workflow, segment, subject_id, ts, next_attempt_at, attempts)
        SELECT e.occurrence, r.workflow, e.segment, e.subject_id, e.ts,
          ${now} + $3::double precision * interval '1 millisecond', 0
        FROM entered e
        JOIN ${t.segmentTrigger} r ON r.segment = e.segment
        JOIN ${t.segment} s ON s.id = e.segment AND s.seeding_since IS NULL
        RETURNING occurrence, workflow, segment, subject_id, ts
      ),
      gone AS (
        DELETE FROM ${t.segmentMember} m USING verdict v
        WHERE m.segment = v.segment AND m.subject_id = v.subject_id AND NOT v.holds
        RETURNING m.occurrence
      ),
      dropped AS (
        DELETE FROM ${t.segmentStart} s USING gone g WHERE s.occurrence = g.occurrence
      ),
      kept AS (
        INSERT INTO ${t.segmentState} (segment, subject_id, recheck_at)
        SELECT segment, subject_id, recheck_at FROM verdict WHERE recheck_at IS NOT NULL
        ON CONFLICT (segment, subject_id) DO UPDATE SET recheck_at = EXCLUDED.recheck_at
      ),
      cleared AS (
        DELETE FROM ${t.segmentState} st USING verdict v
        WHERE st.segment = v.segment AND st.subject_id = v.subject_id AND v.recheck_at IS NULL
      )
      SELECT
        coalesce((SELECT json_agg(json_build_object(
          'segment', segment, 'workflow', workflow, 'subject', subject_id,
          'occurrence', occurrence, 'since', ${MS('ts')}) ORDER BY subject_id, segment, workflow)
          FROM owed), '[]'::json) AS owed,
        (SELECT count(*) FROM entered)::int AS entered,
        (SELECT count(*) FROM gone)::int AS left`;
    return { ...program, statement, params };
  }

  /** Locks the users (sorted, one statement) and runs the transition over the pairs. */
  private async transition(
    tx: SqlClientLike,
    program: Program,
    users: readonly string[],
    pairs: readonly { segment: string; subject_id: string; if_new?: boolean }[],
    now: number
  ): Promise<TransitionResult> {
    await beginReadCommitted(tx);
    const sorted = [...new Set(users)].sort();
    await tx.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), hashtext(u)) FROM unnest($2::text[]) AS u`,
      [this.schema, sorted]
    );
    if (pairs.length === 0 || program.ids.length === 0) return { owed: [], entered: 0, left: 0 };
    // Counts arrive as bigint text on some drivers, and `since` as a JSON number or text
    const [row] = await tx.query<{ owed: unknown; entered: unknown; left: unknown }>(
      program.statement,
      [JSON.stringify(pairs), now, START_RETRY_MS, ...program.params]
    );
    const raw = typeof row?.owed === 'string' ? JSON.parse(row.owed) : row?.owed;
    const owed = (raw ?? []) as (Omit<OwedStart, 'since'> & { since: unknown })[];
    for (const start of owed) start.since = Number(start.since);
    return {
      owed: owed as OwedStart[],
      entered: Number(row?.entered ?? 0),
      left: Number(row?.left ?? 0),
    };
  }

  /** The deployed segments' conditions, as of the last deploy. */
  async definitions(): Promise<ReadonlyMap<string, ConditionIR>> {
    return (await this.program()).definitions;
  }

  /** The segments a write can move, for one user: what it changed, and everything if they are new. */
  async refresh(subject: string, changes: SegmentChanges, now: number): Promise<TransitionResult> {
    const program = await this.program();
    const affected = new Set<string>();
    if (changes.all === true) for (const id of program.ids) affected.add(id);
    for (const event of changes.events ?? []) {
      for (const id of program.byEvent.get(event) ?? []) affected.add(id);
    }
    if (changes.properties === 'all') {
      for (const ids of program.byProperty.values()) for (const id of ids) affected.add(id);
    } else {
      for (const property of changes.properties ?? []) {
        for (const id of program.byProperty.get(property) ?? []) affected.add(id);
      }
    }
    for (const channel of changes.channels ?? []) {
      for (const id of program.byChannel.get(channel) ?? []) affected.add(id);
    }
    if (changes.devices === true) for (const id of program.onDevices) affected.add(id);
    const pairs = [
      ...[...affected].map((segment) => ({ segment, subject_id: subject })),
      // A user evaluated for the first time is evaluated for everything
      ...program.ids
        .filter((id) => !affected.has(id))
        .map((segment) => ({ segment, subject_id: subject, if_new: true })),
    ];
    if (pairs.length === 0) return { owed: [], entered: 0, left: 0 };
    return this.sql.transaction((tx) => this.transition(tx, program, [subject], pairs, now));
  }

  /** The pairs whose time to be looked at again has come, the earliest first. */
  async sweepDue(
    now: number,
    limit = SEGMENT_BATCH
  ): Promise<TransitionResult & { users: number }> {
    return this.sql.transaction(async (tx) => {
      const program = await this.program(tx);
      const due = await tx.query<{ segment: string; subject_id: string }>(
        `SELECT segment, subject_id FROM ${this.t.segmentState}
         WHERE recheck_at <= ${TS('$1')} ORDER BY recheck_at, segment, subject_id LIMIT $2::int`,
        [now, limit]
      );
      const users = [...new Set(due.map((row) => row.subject_id))];
      const result = await this.transition(tx, program, users, due, now);
      return { ...result, users: due.length };
    });
  }

  /**
   * One batch of the seeding of the first segment being seeded: the next known users past its
   * cursor. Returns undefined when no segment is being seeded. The last batch ends the seeding,
   * so from the next transition on an entry owes its starts.
   */
  async seed(
    now: number,
    limit = SEGMENT_BATCH
  ): Promise<{ segment: string; users: number; done: boolean } | undefined> {
    return this.sql.transaction(async (tx) => {
      const [segment] = await tx.query<{
        id: string;
        since: number | string;
        cursor: string | null;
      }>(
        `SELECT id, ${MS('seeding_since')} AS since, seed_cursor AS cursor FROM ${this.t.segment}
         WHERE seeding_since IS NOT NULL ORDER BY seeding_since, id LIMIT 1`
      );
      if (segment === undefined) return undefined;
      const after = segment.cursor ?? '';
      // Segments are about users: an anonymous subject is not in one until they sign in
      const users = (
        await tx.query<{ id: string }>(
          `SELECT id FROM ${this.t.subject} WHERE kind = 'user' AND id > $1 ORDER BY id LIMIT $2::int`,
          [after, limit]
        )
      ).map((row) => row.id);
      const program = await this.program(tx);
      const pairs = program.ids.includes(segment.id)
        ? users.map((subject_id) => ({ segment: segment.id, subject_id }))
        : [];
      await this.transition(tx, program, users, pairs, now);
      const done = users.length < limit;
      // Only the seeding this batch belongs to: a deploy in between started another
      await tx.query(
        done
          ? `UPDATE ${this.t.segment} SET seeding_since = NULL, seed_cursor = NULL
             WHERE id = $1 AND seeding_since = ${TS('$2')}`
          : `UPDATE ${this.t.segment} SET seed_cursor = $3
             WHERE id = $1 AND seeding_since = ${TS('$2')}`,
        done
          ? [segment.id, Number(segment.since)]
          : [segment.id, Number(segment.since), users.at(-1)]
      );
      return { segment: segment.id, users: users.length, done };
    });
  }

  /** Owed starts whose retry time has come, the earliest first. */
  async dueStarts(now: number, limit: number): Promise<OwedStart[]> {
    const rows = await this.sql.query<{
      segment: string;
      workflow: string;
      subject_id: string;
      occurrence: string;
      since: number | string;
    }>(
      `SELECT segment, workflow, subject_id, occurrence, ${MS('ts')} AS since FROM ${this.t.segmentStart}
       WHERE next_attempt_at <= ${TS('$1')} ORDER BY next_attempt_at LIMIT $2::int`,
      [now, limit]
    );
    return rows.map((row) => ({
      segment: row.segment,
      workflow: row.workflow,
      subject: row.subject_id,
      occurrence: row.occurrence,
      since: Number(row.since),
    }));
  }

  async completeStart(start: Pick<OwedStart, 'occurrence' | 'workflow'>): Promise<void> {
    await this.sql.query(
      `DELETE FROM ${this.t.segmentStart} WHERE occurrence = $1 AND workflow = $2`,
      [start.occurrence, start.workflow]
    );
  }

  /** Puts a failed start off: the delay doubles with each attempt, up to a day. */
  async deferStart(start: Pick<OwedStart, 'occurrence' | 'workflow'>, now: number): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.t.segmentStart} SET attempts = attempts + 1,
         next_attempt_at = ${TS('$3')} + least(86400000, $4::double precision * power(2, attempts))
           * interval '1 millisecond'
       WHERE occurrence = $1 AND workflow = $2`,
      [start.occurrence, start.workflow, now, START_RETRY_MS]
    );
  }

  /** Whether anything is left for the sweep at `now`: a seeding under way or a pair due. */
  async pending(now: number): Promise<boolean> {
    const [row] = await this.sql.query<{ pending: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ${this.t.segment} WHERE seeding_since IS NOT NULL)
         OR EXISTS (SELECT 1 FROM ${this.t.segmentState} WHERE recheck_at <= ${TS('$1')}) AS pending`,
      [now]
    );
    return row?.pending ?? false;
  }
}

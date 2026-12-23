import postgres from 'postgres';
import { type JourneyConfig, resolveRuntime } from 'sendwend';
import { postgresJsClient } from 'sendwend/postgres-js';
import { DEFAULT_SCHEMA, PostgresJourneyStore, broadcastAudienceByTimeZone } from 'sendwend/store';
import {
  type BroadcastAudience,
  type BroadcastRunReport,
  type DeviceOwner,
  type EmailSubscriptionStatus,
  type Granularity,
  type MessageContentView,
  type MessageDetail,
  type MessageLogEntry,
  type MessageLogStatus,
  type MessageStat,
  type MetricChannel,
  type PerformanceTotals,
  type Person,
  type SearchKind,
  type SegmentStats,
  type SegmentTotals,
  type StatsRange,
  type StatsSource,
  type TimelineItem,
  defineStats,
  parseEmailStatusFilter,
  parseMessageLogChannel,
  parseMessageLogStatus,
  searchWords,
} from './config';

/** The most rows of each kind a person's timeline reads. */
const TIMELINE_LIMIT = 200;

/**
 * `@sendwend/studio/postgres` — the Studio's numbers read straight from the reporting a
 * journeyWorker on Postgres keeps (the engine's schema, `database.schema` in the config). The
 * Studio runs a stats source on its dev server, never in the browser, so it connects with a real
 * connection string:
 *
 *   // workflow.stats.ts
 *   export default postgresStats({ config, connectionString: process.env.STATS_DATABASE_URL });
 *
 * Time: a fast-forwarded environment (`runtime.<environment>.timeScale`) plays a journey day out
 * in minutes, so every timestamp is read on the journey's clock — `now - (anchor - t) ×
 * timeScale`, the anchor being the latest activity — and the Studio's date ranges are mapped back
 * the same way. A local run of an hour then reads as weeks of history; production (scale 1) is
 * unchanged.
 *
 * Days: the Studio's dates are the viewer's calendar days, so buckets are cut in the same time
 * zone (this machine's by default). Cut in UTC instead, "today" east of Greenwich is an empty
 * bucket on every chart.
 */

export interface PostgresStatsOptions {
  /** The project's `workflow.config.ts`: its database schema, and the runtime's time scale. */
  config: JourneyConfig;
  connectionString: string;
  /**
   * Which `runtime` entry the data was written under; `production` by default. A fast-forwarded
   * environment stretches every date by its `timeScale`, so name the environment the database
   * belongs to: a production database read as `development` had every journey day plotted as
   * minutes.
   */
  environment?: string;
  /** The zone the Studio's days are cut in; this machine's by default. */
  timeZone?: string;
  /**
   * Keep the pool's connections open and ready while the Studio runs: opened when the pool is,
   * and touched every few minutes. A connection to a database far away takes several round trips
   * to open (TCP, TLS, sign-in), more than the queries of a page; opened on demand, every page
   * after a pause paid that first. Off by default: a pool kept warm holds connections open to the
   * database the whole time the Studio runs, so a serverless one that suspends when idle never
   * does. The CLI turns it on with `--keep-warm` (or `STATS_KEEP_WARM=1`).
   */
  keepWarm?: boolean;
}

/** A calendar day `count` days from a `YYYY-MM-DD` one: plain date math, no zone in it. */
const addDays = (day: string, count: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/**
 * An `ilike` pattern for text containing `needle` as typed: `%` and `_` are wildcards there, and
 * unescaped a search for "100%" found everyone with a "100".
 */
export const likeContains = (needle: string): string =>
  `%${needle.replace(/[\\%_]/g, String.raw`\$&`)}%`;

/**
 * The smallest UUID v7 of an instant. Event and message ids carry their row's own time, so a time
 * range reads as a range of the primary key, where `ts` and `sent_at` alone have no index.
 */
export const uuidFloor = (iso: string): string => {
  const hex = Math.max(0, Date.parse(iso)).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-0000-0000-000000000000`;
};

/**
 * One pool per database across reloads: the dev server re-evaluates the stats module on every
 * config change, and a pool per evaluation kept its connections open until Postgres ran out.
 */
const pools = ((
  globalThis as { __workflowStatsPools?: Map<string, postgres.Sql> }
).__workflowStatsPools ??= new Map());

/**
 * Connections per pool. A page asks for several things at once (the segment page: its members,
 * its numbers and the segment list), and each opens with every query it needs in flight, so they
 * run side by side instead of waiting on one another; postgres.js queues the rest on these.
 */
const POOL_SIZE = 4;

/** How often a warm pool touches its connections: well inside common idle cut-offs (NAT, proxies). */
const KEEP_WARM_MS = 4 * 60_000;

/** Seconds an idle connection stays open when the pool is not kept warm. */
const IDLE_TIMEOUT_S = 10 * 60;

/** Open every connection of the pool now (one trivial query on each); a failure is left for the next real query to report. */
function warm(sql: postgres.Sql): void {
  for (let i = 0; i < POOL_SIZE; i++) {
    Promise.resolve()
      .then(() => sql`select 1`)
      .catch(() => {});
  }
}

/** The keep-warm timer of each pool, by connection string: one per pool, however often the stats module is evaluated. */
const warmers = ((
  globalThis as { __workflowStatsWarmers?: Map<string, { unref?: () => void }> }
).__workflowStatsWarmers ??= new Map());

/** The pools opened here, the only ones kept warm (one put in `pools` by other means is left alone). */
const opened = ((globalThis as { __workflowStatsOpened?: Set<string> }).__workflowStatsOpened ??=
  new Set());

function pool(connectionString: string, keepWarm: boolean): postgres.Sql {
  let sql = pools.get(connectionString);
  if (sql === undefined) {
    sql = postgres(connectionString, {
      max: POOL_SIZE,
      idle_timeout: IDLE_TIMEOUT_S,
      fetch_types: false,
    });
    pools.set(connectionString, sql);
    opened.add(connectionString);
  }
  if (!opened.has(connectionString)) return sql;
  // The setting as this evaluation of the stats module has it: a reload may have changed it
  const timer = warmers.get(connectionString);
  if (keepWarm && timer === undefined) {
    warm(sql);
    const started = setInterval(warm, KEEP_WARM_MS, sql) as unknown as { unref?: () => void };
    // Never what keeps the dev server alive
    started.unref?.();
    warmers.set(connectionString, started);
  } else if (!keepWarm && timer !== undefined) {
    clearInterval(timer as unknown as ReturnType<typeof setInterval>);
    warmers.delete(connectionString);
  }
  return sql;
}

/**
 * The time scale the data was written at: the config's `runtime` entry for `environment`,
 * `production` when none is named. The old default, `development`, read a production database
 * at the fast-forwarded scale and plotted every journey day as minutes.
 */
export function statsTimeScale(config: JourneyConfig, environment = 'production'): number {
  return resolveRuntime(config.runtime, environment).timeScale;
}

/**
 * What the engine records for a step that sent the person nothing (see `MessageStat.skipped`);
 * the queries below spell the same two out.
 */
const SKIP_REASONS = ['no_device', 'opted_out'] as const;

/**
 * The skips laid on the send site's rows: on its first channel, or on a row of its own when the
 * step sent nothing in the range (a push to people none of whom had a device: channel `push`).
 * The skip rows themselves, all-zero copies, are dropped.
 */
export function withSkips(
  copies: readonly MessageStat[],
  skips: readonly {
    nodeId: string;
    template: string;
    noDevice: number;
    optedOut: number;
    reached: number;
  }[]
): MessageStat[] {
  const site = (row: { nodeId: string; template: string }) => `${row.nodeId}\u0000${row.template}`;
  const bySite = new Map(skips.map((skip) => [site(skip), skip]));
  const rows: MessageStat[] = [];
  const placed = new Set<string>();
  for (const row of copies) {
    const key = site(row);
    const skip = bySite.get(key);
    const empty = row.sent === 0 && row.delivered === 0 && row.unsubscribed === 0;
    // A skip-only row stands for the site only when no channel of it sent anything
    if (empty && copies.some((other) => site(other) === key && other.sent > 0)) continue;
    if (skip !== undefined && !placed.has(key)) {
      placed.add(key);
      const { noDevice, optedOut, reached } = skip;
      rows.push({ ...row, skipped: { noDevice, optedOut, reached } });
    } else if (!empty) rows.push(row);
  }
  return rows;
}

export function postgresStats(options: PostgresStatsOptions): StatsSource {
  const sql = pool(options.connectionString, options.keepWarm ?? false);
  const schema = options.config.database?.schema ?? DEFAULT_SCHEMA;
  /** A table of the engine's schema. */
  const t = (name: string) => sql(`${schema}.${name}`);
  const scale = statsTimeScale(options.config, options.environment);
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  /**
   * The moment the journey clock reads "now": the latest activity in the data, so a
   * fast-forwarded run keeps reading as the history up to today however long ago it ran —
   * anchored on the real now instead, a run from last night had drifted hundreds of journey days
   * out of every range by morning. Segment snapshots are not activity: an idle engine keeps
   * sweeping, and anchoring on its last sweep drifted the same way. Computed per call (never shared across concurrent requests).
   */
  async function readAnchor(now: number): Promise<number> {
    if (scale === 1) return now;
    const rows = await sql<{ latest: Date | null }[]>`
      select greatest(
        (select max(sent_at) from ${t('message')}),
        (select max(node_at) from ${t('instance')}),
        (select max(finished_at) from ${t('instance')}),
        (select max(ts) from ${t('event')}),
        (select max(opened_at) from ${t('message_open')}),
        (select max(clicked_at) from ${t('message_click')})
      ) as latest`;
    const row = rows.at(0);
    const latest =
      row?.latest === null || row?.latest === undefined ? now : new Date(row.latest).getTime();
    return Math.min(latest, now);
  }

  /** `YYYY-MM-DD` of an instant in the viewer's zone. */
  const localDate = (ms: number) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(ms);

  /** The instant a local calendar day starts (two-pass offset refinement handles DST transitions). */
  function startOfLocalDay(day: string): number {
    const utcMidnight = Date.parse(`${day}T00:00:00Z`);
    const offsetAt = (ms: number): number => {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
          timeZone,
          hourCycle: 'h23',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
          .formatToParts(ms)
          .map((part) => [part.type, part.value])
      );
      const n = (type: string) => Number(parts[type] ?? 0);
      const wall = Date.UTC(
        n('year'),
        n('month') - 1,
        n('day'),
        n('hour'),
        n('minute'),
        n('second')
      );
      return wall - ms;
    };
    const guess = utcMidnight - offsetAt(utcMidnight);
    return utcMidnight - offsetAt(guess);
  }

  /** Per-request clock snapshot so concurrent queries never overwrite each other's anchor. */
  async function openClock() {
    const now = Date.now();
    const anchor = await readAnchor(now);
    const nowIso = new Date(now).toISOString();
    const anchorIso = new Date(anchor).toISOString();

    /** An instant on the journey's clock: `now - (anchor - t) × timeScale`. */
    const onJourneyClock = (instant: postgres.PendingQuery<postgres.Row[]>) =>
      sql`(${nowIso}::timestamptz - (${anchorIso}::timestamptz - ${instant}) * ${scale}::float)`;
    const virtual = (column: string) => onJourneyClock(sql`${sql(column)}`);
    /** A column on the journey's clock, as a wall-clock time in the viewer's zone. */
    const local = (column: string) => sql`(${virtual(column)} at time zone ${timeZone})`;

    /** Half-open `[from, to)` real instants covering the virtual local `YYYY-MM-DD` range. */
    const realRange = ({ from, to }: StatsRange): { from: string; to: string } => {
      const back = (ms: number) => new Date(anchor - (now - ms) / scale).toISOString();
      // The end is the start of the next local day, not 24 hours on: a DST day is 23 or 25
      return { from: back(startOfLocalDay(from)), to: back(startOfLocalDay(addDays(to, 1))) };
    };

    /** The last N journey days, oldest first, as local `YYYY-MM-DD`. */
    const lastDays = (count = 14): string[] => {
      const today = localDate(now);
      return Array.from({ length: count }, (_, i) => addDays(today, i - (count - 1)));
    };

    const clock = scale === 1 ? undefined : { now, anchor, scale };
    return { onJourneyClock, local, realRange, lastDays, clock };
  }

  /**
   * When a copy reached its recipient: the transport's acceptance for email and Android, the
   * device's own report for iOS and the web — a push APNs or a push service accepted can still
   * never arrive (the app was deleted, the device stayed off). An app version without the
   * reporting extension shows its iOS pushes undelivered.
   */
  const reached = sql`(case when m.channel in ('push_ios', 'push_web') then m.device_delivered_at else m.delivered_at end)`;

  /**
   * A converted instance: `converted_at` is set whatever the status (with `exitOnMatch: false` a
   * conversion ends `completed`); rows written before the column existed only had status `goal`.
   */
  const converted = sql`(converted_at is not null or status = 'goal')`;

  /**
   * A copy sent to the person themselves. A Slack or Discord post is logged under the person whose
   * journey made it but goes to a team channel, where nobody's open is ever known: counted in, it
   * would be one more message to them and lower every open rate.
   */
  const toPerson = sql`(m.channel not in ('slack', 'discord'))`;

  /**
   * A copy that went out, or was meant to: not a step that skipped the person (no device for a
   * push, or opted out), which the engine records as a row it never sent. Counted in, a skip
   * would be one more message sent and lower every delivery rate.
   */
  const notSkipped = (column = sql`m.undelivered_reason`) =>
    sql`(${column} is null or ${column} not in ('no_device', 'opted_out'))`;
  const isSkipped = sql`(m.undelivered_reason in ('no_device', 'opted_out'))`;

  const channelFilter = (channel: MetricChannel | undefined) =>
    channel === undefined ? sql`true` : sql`m.channel = ${channel}`;

  /**
   * The engine keys everything by subject (a UUID); people are shown and looked up by the app's
   * user id. A visitor nobody signed in as has none: their subject id stands in for it.
   */
  const userIdOf = (subject: postgres.PendingQuery<postgres.Row[]>) =>
    sql`coalesce((select ui.value from ${t('identity')} ui
      where ui.subject_id = ${subject} and ui.kind = 'user'), ${subject})`;
  const subjectOf = (id: string) =>
    sql`coalesce((select ui.subject_id from ${t('identity')} ui
      where ui.kind = 'user' and ui.value = ${id}), ${id})`;

  /** Workflow id → display name, for the timeline's sentences. */
  const workflowNames = new Map(
    [...options.config.workflows, ...(options.config.broadcasts ?? [])].map((builder) => {
      const ir = builder.toIR();
      return [ir.id, ir.meta?.name ?? ir.id] as const;
    })
  );

  /**
   * A profile's email status (`emailSubscriptionStatus` in config.ts, the same rule): `p` is the
   * profile row. Only the opt-out of all email counts; without it, an email address is enough.
   */
  const emailOptOut = sql`(select s.ts from ${t('suppression')} s
    where s.subject_id = p.subject_id and s.channel = 'email' and s.topic is null)`;
  const emailStatus = sql`(case
    when exists ${emailOptOut} then 'unsubscribed'
    when jsonb_typeof(p.props->'email') = 'string' and p.props->>'email' <> '' then 'subscribed'
    else 'unknown' end)`;

  /**
   * The People filter: name, email or id containing the text, membership of a segment, and an
   * email status.
   */
  const peopleWhere = (
    search: string | undefined,
    segment: string | undefined,
    status: EmailSubscriptionStatus | undefined
  ) => {
    const needle = search?.trim() ?? '';
    const like = likeContains(needle);
    const text =
      needle === ''
        ? sql`true`
        : sql`(${userIdOf(sql`p.subject_id`)} ilike ${like} or p.props->>'email' ilike ${like}
            or p.props->>'name' ilike ${like})`;
    const member =
      segment === undefined
        ? sql`true`
        : sql`exists (select 1 from ${t('segment_member')} sm
            where sm.subject_id = p.subject_id and sm.segment = ${segment})`;
    const email = status === undefined ? sql`true` : sql`${emailStatus} = ${status}`;
    return sql`${text} and ${member} and ${email}`;
  };

  /** A copy's status as the Messages page names it (`MessageLogStatus`): its furthest step. */
  const statusOf = (row: MessageRow): MessageLogStatus =>
    row.clicked_at !== null
      ? 'clicked'
      : row.opened_at !== null
        ? 'human_opened'
        : row.machine_touched
          ? 'machine_opened'
          : row.delivered
            ? 'delivered'
            : row.reason === null
              ? 'sent'
              : (SKIP_REASONS as readonly string[]).includes(row.reason)
                ? 'skipped'
                : 'undelivered';

  /**
   * The Messages page's filter over `message m`, `message_content c` and `profile p`: copies to a
   * person (no Slack or Discord post), narrowed by text, channel and status.
   */
  const messageLogWhere = (search: string | undefined, channel: unknown, status: unknown) => {
    /* Every word must match somewhere, in any order: "noah docs" is Noah's copies about docs. */
    const wordMatches = (word: string) => {
      const like = likeContains(word);
      /* Workflows are named in their definitions, not in the table: match the names here. */
      const named = [...workflowNames]
        .filter(([, name]) => name.toLowerCase().includes(word.toLowerCase()))
        .map(([id]) => id);
      return sql`(m.subject_id = ${subjectOf(word)} or m.template ilike ${like}
        or m.workflow ilike ${like} or m.workflow = any(${named})
        or m.id::text = ${word.toLowerCase()} or m.provider_message_id = ${word}
        or c.recipient ilike ${like} or c.title ilike ${like} or c.body ilike ${like}
        or p.props->>'email' ilike ${like} or p.props->>'name' ilike ${like})`;
    };
    const text = searchWords(search).reduce(
      (all, word) => sql`${all} and ${wordMatches(word)}`,
      sql`true`
    );
    const wanted = parseMessageLogChannel(channel);
    const onChannel =
      wanted === undefined
        ? sql`true`
        : wanted === 'email'
          ? sql`m.channel = 'email'`
          : sql`m.channel like 'push%'`;
    const ended = parseMessageLogStatus(status);
    /* Each status is the copy's furthest step, so the filters never overlap. */
    const untouched = sql`m.opened_at is null and m.clicked_at is null`;
    const inStatus =
      ended === undefined
        ? sql`true`
        : ended === 'clicked'
          ? sql`m.human_clicked_at is not null`
          : ended === 'human_opened'
            ? sql`m.human_clicked_at is null and m.human_opened_at is not null`
            : ended === 'machine_opened'
              ? sql`m.human_clicked_at is null and m.human_opened_at is null
                  and (m.opened_at is not null or m.clicked_at is not null)`
              : ended === 'delivered'
                ? sql`${untouched} and ${reached} is not null`
                : ended === 'sent'
                  ? sql`${untouched} and ${reached} is null and m.undelivered_reason is null`
                  : ended === 'skipped'
                    ? sql`${untouched} and ${isSkipped}`
                    : sql`${untouched} and ${reached} is null and m.undelivered_reason is not null
                        and not ${isSkipped}`;
    return sql`${toPerson} and ${text} and ${onChannel} and ${inStatus}`;
  };

  const messageFrom = sql`${t('message')} m
    left join ${t('message_content')} c on c.message_id = m.id
    left join ${t('profile')} p on p.subject_id = m.subject_id`;

  interface MessageRow {
    id: string;
    at: Date;
    workflow: string;
    template: string;
    channel: string;
    node_id: string;
    person: string;
    person_name: string | null;
    recipient: string | null;
    title: string | null;
    delivered: boolean;
    reason: string | null;
    opened_at: Date | null;
    clicked_at: Date | null;
    /** Opened or clicked by anyone, a machine included. */
    machine_touched: boolean;
    has_content: boolean;
  }

  const messageColumns = (
    at: (column: postgres.PendingQuery<postgres.Row[]>) => postgres.PendingQuery<postgres.Row[]>
  ) => sql`m.id, ${at(sql`m.sent_at`)} as at, m.workflow, m.template, m.channel, m.node_id,
    ${userIdOf(sql`m.subject_id`)} as person, p.props->>'name' as person_name, c.recipient,
    c.title,
    ${reached} is not null as delivered, m.undelivered_reason as reason,
    ${at(sql`m.human_opened_at`)} as opened_at, ${at(sql`m.human_clicked_at`)} as clicked_at,
    (m.opened_at is not null or m.clicked_at is not null) as machine_touched,
    c.message_id is not null as has_content`;

  const messageEntry = (row: MessageRow): MessageLogEntry => {
    const iso = (value: Date | string | null) =>
      value === null ? null : new Date(value).toISOString();
    return {
      id: row.id,
      at: new Date(row.at).toISOString(),
      workflow: row.workflow,
      workflowName: workflowNames.get(row.workflow) ?? row.workflow,
      template: row.template,
      channel: row.channel,
      nodeId: row.node_id,
      person: row.person,
      personName: row.person_name,
      recipient: row.recipient,
      title: row.title,
      status: statusOf(row),
      reason: row.reason,
      openedAt: iso(row.opened_at),
      clickedAt: iso(row.clicked_at),
      hasContent: row.has_content,
    };
  };

  /** The definitions live now: every workflow a trigger routes to, as its stored IR. */
  const deployed = sql`(select ir.ir from ${t('ir')} ir where ir.content_hash in (
    select hash from ${t('trigger')} union select hash from ${t('segment_trigger')}
    union select hash from ${t('date_trigger')}))`;

  /**
   * Each kind's ids with the texts the database holds for it. A segment is stored without its
   * display name and a template as the key its nodes send, so those two have only ids.
   */
  const searchable = {
    workflows: sql`select ir->>'id' as id,
      array_remove(array[ir->>'id', ir->'meta'->>'name', ir->'meta'->>'description'], null) as texts
      from ${deployed} d`,
    segments: sql`select id, array[id] as texts from ${t('segment')}`,
    templates: sql`select distinct key #>> '{}' as id, array[key #>> '{}'] as texts
      from ${deployed} d, jsonb_path_query(d.ir, 'strict $.**.template') key
      where jsonb_typeof(key) = 'string'`,
  } satisfies Record<SearchKind, postgres.PendingQuery<postgres.Row[]>>;

  /**
   * People as the list and the person page show them: the profile, the first and last event,
   * their instances (running and all), their message copies and what became of them, and what
   * they opted out of. Most recently seen first.
   */
  async function personRows(
    onJourneyClock: (
      instant: postgres.PendingQuery<postgres.Row[]>
    ) => postgres.PendingQuery<postgres.Row[]>,
    where: postgres.PendingQuery<postgres.Row[]>,
    limit: number,
    offset: number
  ): Promise<Person[]> {
    const rows = await sql<
      {
        id: string;
        props: Record<string, unknown> | null;
        first_seen: Date | null;
        last_seen: Date | null;
        active: number;
        total: number;
        sent: number;
        opened: number;
        clicked: number;
        undelivered: number;
        no_device: number;
        opted_out: string[] | null;
        email_status: EmailSubscriptionStatus;
        email_opt_out_at: Date | null;
        segments: { id: string; since: string }[] | null;
      }[]
    >`
      select ${userIdOf(sql`p.subject_id`)} as id, p.props,
        ${onJourneyClock(sql`seen.first_ts`)} as first_seen,
        ${onJourneyClock(sql`p.last_ts`)} as last_seen,
        coalesce(i.active, 0) as active, coalesce(i.total, 0) as total,
        coalesce(msg.sent, 0) as sent, coalesce(msg.opened, 0) as opened,
        coalesce(msg.clicked, 0) as clicked, coalesce(msg.undelivered, 0) as undelivered,
        coalesce(msg.no_device, 0) as no_device,
        sup.opted_out, seg.segments, p.email_status,
        ${onJourneyClock(sql`p.email_opt_out_at`)} as email_opt_out_at
      from (
        -- The page first, by the one thing it is ordered by: the rest is counted for its people only
        select p.subject_id, p.props,
          (select max(ts) from ${t('event')} e where e.subject_id = p.subject_id) as last_ts,
          ${emailStatus} as email_status, ${emailOptOut} as email_opt_out_at
        from ${t('profile')} p
        where ${where}
        order by last_ts desc nulls last, p.subject_id
        limit ${limit} offset ${offset}
      ) p
      left join lateral (
        select min(ts) as first_ts from ${t('event')} e where e.subject_id = p.subject_id
      ) seen on true
      left join lateral (
        select count(*) filter (where status = 'running')::int as active, count(*)::int as total
        from ${t('instance')} i where i.subject_id = p.subject_id
      ) i on true
      left join lateral (
        select count(*) filter (where ${notSkipped()})::int as sent,
          count(opened_at) filter (where ${reached} is not null)::int as opened,
          count(clicked_at) filter (where ${reached} is not null)::int as clicked,
          count(*) filter (where undelivered_reason is not null and ${notSkipped()})::int as undelivered,
          count(*) filter (where undelivered_reason = 'no_device')::int as no_device
        from ${t('message')} m where m.subject_id = p.subject_id and ${toPerson}
      ) msg on true
      left join lateral (
        select json_agg(coalesce(topic, channel) order by ts) as opted_out
        from ${t('suppression')} s where s.subject_id = p.subject_id
      ) sup on true
      left join lateral (
        select json_agg(json_build_object('id', sm.segment, 'since', ${onJourneyClock(sql`sm.ts`)})
          order by sm.ts desc, sm.segment) as segments
        from ${t('segment_member')} sm where sm.subject_id = p.subject_id
      ) seg on true
      order by p.last_ts desc nulls last, p.subject_id`;
    return rows.map((row) => {
      const { email, ...properties } = row.props ?? {};
      const person: Person = {
        id: row.id,
        properties,
        journeys: { active: row.active, total: row.total },
        messages: {
          sent: row.sent,
          opened: row.opened,
          clicked: row.clicked,
          undelivered: row.undelivered,
          noDevice: row.no_device,
        },
        optedOut: row.opted_out ?? [],
        emailSubscription: {
          status: row.email_status,
          ...(row.email_opt_out_at === null
            ? {}
            : { since: new Date(row.email_opt_out_at).toISOString() }),
        },
        segments: (row.segments ?? []).map(({ id, since }) => ({
          id,
          since: new Date(since).toISOString(),
        })),
      };
      if (typeof email === 'string') person.email = email;
      if (row.first_seen !== null) person.createdAt = new Date(row.first_seen).toISOString();
      if (row.last_seen !== null) person.lastSeenAt = new Date(row.last_seen).toISOString();
      return person;
    });
  }

  return defineStats({
    async reports() {
      const { onJourneyClock, local, realRange, lastDays } = await openClock();
      const days = lastDays();
      const window = realRange({ from: days[0] ?? '', to: days.at(-1) ?? '' });
      const [totals, engagement, series, conversions, entries, failures] = await Promise.all([
        sql<
          { id: string; entered: number; active: number; completed: number; converted: number }[]
        >`
          select workflow as id,
            count(*)::int as entered,
            count(*) filter (where status = 'running')::int as active,
            count(*) filter (where status in ('completed', 'exited', 'exit_when', 'goal'))::int as completed,
            count(*) filter (where ${converted})::int as converted
          from ${t('instance')} group by workflow`,
        sql<{ id: string; delivered: number; opened: number; clicked: number }[]>`
          select workflow as id,
            count(${reached})::int as delivered,
            count(opened_at) filter (where ${reached} is not null)::int as opened,
            count(clicked_at) filter (where ${reached} is not null)::int as clicked
          from ${t('message')} m where ${toPerson} group by workflow`,
        sql<{ id: string; day: string; delivered: number; opened: number; clicked: number }[]>`
          select workflow as id, to_char(${local('delivered_at')}, 'YYYY-MM-DD') as day,
            count(${reached})::int as delivered,
            count(opened_at) filter (where ${reached} is not null)::int as opened,
            count(clicked_at) filter (where ${reached} is not null)::int as clicked
          from ${t('message')} m
          where ${toPerson} and delivered_at >= ${window.from} and delivered_at < ${window.to}
          group by 1, 2`,
        sql<{ id: string; day: string; converted: number }[]>`
          select workflow as id,
            to_char(${onJourneyClock(sql`coalesce(converted_at, finished_at)`)} at time zone ${timeZone}, 'YYYY-MM-DD') as day,
            count(*)::int as converted
          from ${t('instance')}
          where ${converted}
            and coalesce(converted_at, finished_at) >= ${window.from}
            and coalesce(converted_at, finished_at) < ${window.to}
          group by 1, 2`,
        sql<{ id: string; day: string; entered: number }[]>`
          select workflow as id, to_char(${local('entered_at')}, 'YYYY-MM-DD') as day,
            count(*)::int as entered
          from ${t('instance')}
          where entered_at >= ${window.from} and entered_at < ${window.to}
          group by 1, 2`,
        // Failed entries: the run died (an outage, a bug), as the entry ledger records them
        sql<{ id: string; failed: number }[]>`
          select workflow as id, count(*)::int as failed
          from ${t('entry')} where status = 'failed' group by workflow`,
      ]);
      const daily = (id: string, rows: { id: string; day: string }[], key: string) =>
        days.map(
          (day) =>
            (
              rows.find((r) => r.id === id && r.day === day) as Record<string, number> | undefined
            )?.[key] ?? 0
        );
      return totals.map((total) => {
        const e = engagement.find((row) => row.id === total.id);
        return {
          id: total.id,
          entered: total.entered,
          active: total.active,
          completed: total.completed,
          converted: total.converted,
          delivered: e?.delivered ?? 0,
          opened: e?.opened ?? 0,
          clicked: e?.clicked ?? 0,
          failed: failures.find((row) => row.id === total.id)?.failed ?? 0,
          series: {
            entered: daily(total.id, entries, 'entered'),
            delivered: daily(total.id, series, 'delivered'),
            opened: daily(total.id, series, 'opened'),
            clicked: daily(total.id, series, 'clicked'),
            converted: daily(total.id, conversions, 'converted'),
          },
        };
      });
    },

    async performance(range) {
      const { local, realRange } = await openClock();
      const { from, to } = realRange(range);
      const [idFrom, idTo] = [uuidFloor(from), uuidFloor(to)];
      const day = (column: string) => sql`to_char(${local(column)}, 'YYYY-MM-DD')`;
      // `grouping sets` answers each day and the whole range (day null) in one pass: a range's
      // percentile cannot be put together from its days'
      const [before, events, messages, starts, failures, calendar] = await Promise.all([
        sql<{ count: number }[]>`
          select count(*)::int as count from ${t('event')} where id < ${idFrom}::uuid`,
        sql<{ day: string | null; events: number }[]>`
          select day, count(*)::int as events from (
            select ${day('ts')} as day from ${t('event')}
            where id >= ${idFrom}::uuid and id < ${idTo}::uuid
          ) e group by grouping sets ((day), ())`,
        sql<
          {
            day: string | null;
            messages: number;
            undelivered: number;
            p50: number | null;
            p95: number | null;
          }[]
        >`
          select day, count(*)::int as messages,
            count(*) filter (where undelivered)::int as undelivered,
            percentile_cont(0.5) within group (order by ms) as p50,
            percentile_cont(0.95) within group (order by ms) as p95
          from (
            select ${day('sent_at')} as day,
              delivered_at is null and undelivered_reason is not null as undelivered,
              -- greatest() skips nulls: unguarded, an undelivered copy measured 0 ms
              case when delivered_at is not null then
                greatest(0, extract(epoch from delivered_at - sent_at) * 1000)::float end as ms
            from ${t('message')} where id >= ${idFrom}::uuid and id < ${idTo}::uuid
              and ${notSkipped(sql`undelivered_reason`)}
          ) m group by grouping sets ((day), ())`,
        // From the claim, not from `ts`: that is the event's own time, which a producer may
        // have set far in the past. Rows from before `claimed_at` existed measure nothing
        sql<{ day: string | null; p50: number | null; p95: number | null }[]>`
          select day, percentile_cont(0.5) within group (order by ms) as p50,
            percentile_cont(0.95) within group (order by ms) as p95
          from (
            select ${day('admitted_at')} as day,
              case when claimed_at is not null then
                greatest(0, extract(epoch from admitted_at - claimed_at) * 1000)::float end as ms
            from ${t('entry')} where admitted_at >= ${from} and admitted_at < ${to}
          ) e group by grouping sets ((day), ())`,
        // A run can die before it is admitted, so its claim stands in for the missing start
        sql<{ day: string | null; failed: number }[]>`
          select day, count(*)::int as failed from (
            select ${day('at')} as day from (
              select coalesce(admitted_at, claimed_at, ts) as at
              from ${t('entry')} where status = 'failed'
            ) f where at >= ${from} and at < ${to}
          ) e group by grouping sets ((day), ())`,
        sql<{ day: string }[]>`
          select to_char(d, 'YYYY-MM-DD') as day
          from generate_series(${range.from}::date, ${range.to}::date, '1 day'::interval) d`,
      ]);
      let eventsTotal = before.at(0)?.count ?? 0;
      const read = (key: string | null): Omit<PerformanceTotals, 'eventsTotal'> => {
        const sent = messages.find((row) => row.day === key);
        const started = starts.find((row) => row.day === key);
        return {
          events: events.find((row) => row.day === key)?.events ?? 0,
          messages: sent?.messages ?? 0,
          undelivered: sent?.undelivered ?? 0,
          failedRuns: failures.find((row) => row.day === key)?.failed ?? 0,
          startP50: started?.p50 ?? null,
          startP95: started?.p95 ?? null,
          sendP50: sent?.p50 ?? null,
          sendP95: sent?.p95 ?? null,
        };
      };
      const days = calendar.map(({ day: date }) => {
        const row = read(date);
        eventsTotal += row.events;
        return Object.assign(row, { date, eventsTotal });
      });
      return { totals: { ...read(null), eventsTotal }, days };
    },

    async broadcastAudience(id): Promise<BroadcastAudience> {
      const builder = options.config.broadcasts?.find((each) => each.toIR().id === id);
      if (builder === undefined) throw new Error(`no broadcast '${id}' in the config`);
      const trigger = builder.toIR().trigger;
      const filter = trigger.type === 'broadcast' ? trigger.filter : undefined;
      // The engine's own count, so the page says what a launch confirms
      const store = new PostgresJourneyStore(postgresJsClient(sql), { schema });
      const now = Date.now();
      const { audience, timeZones } = await broadcastAudienceByTimeZone(store, filter, now);
      return { audience, timeZones, countedAt: new Date(now).toISOString() };
    },

    async broadcastRuns(id) {
      const rows = await sql<
        { at: Date; entered: number; finished_at: Date | null; skipped: string | null }[]
      >`select at, entered, finished_at, skipped from ${t('date_run')}
        where workflow = ${id} order by at desc`;
      const now = Date.now();
      return rows.map((row) => {
        const run: BroadcastRunReport = {
          at: row.at.toISOString(),
          // As the host's describeRun says it
          status:
            row.skipped === 'canceled' || row.skipped === 'superseded'
              ? 'canceled'
              : row.skipped !== null
                ? 'missed'
                : row.finished_at !== null
                  ? 'done'
                  : row.at.getTime() > now
                    ? 'scheduled'
                    : 'sending',
          entered: row.entered,
        };
        if (row.finished_at !== null) run.finishedAt = row.finished_at.toISOString();
        if (row.skipped === 'superseded') run.canceledBy = 'deploy';
        return run;
      });
    },

    async deliverability(range) {
      const { local, realRange, clock } = await openClock();
      const { from, to } = realRange(range);
      const [idFrom, idTo] = [uuidFloor(from), uuidFloor(to)];
      const day = (column: string) => sql`to_char(${local(column)}, 'YYYY-MM-DD')`;
      // Opt-outs of all email (no topic) are the engine's own suppression list. A resubscribe
      // deletes the row, so the past is counted from who is opted out now
      const optOut = sql`s.channel = 'email' and s.topic is null`;
      // Opted out by a bounce report: the provider's list has the address as well
      const counts = sql`count(*)::int as count, count(*) filter (where exists (
        select 1 from ${t('message')} m where m.subject_id = s.subject_id
          and m.channel = 'email' and m.undelivered_reason = 'bounced'))::int as bounced`;
      const [messages, before, added, calendar] = await Promise.all([
        sql<{ day: string | null; sent: number; delivered: number; unsubscribed: number }[]>`
          select day, count(*)::int as sent,
            count(*) filter (where delivered)::int as delivered,
            count(*) filter (where unsubscribed)::int as unsubscribed
          from (
            select ${day('sent_at')} as day, delivered_at is not null as delivered,
              unsubscribed_at is not null as unsubscribed
            from ${t('message')} m
            where id >= ${idFrom}::uuid and id < ${idTo}::uuid and channel = 'email'
              and ${notSkipped()}
          ) m group by grouping sets ((day), ())`,
        sql<{ count: number; bounced: number }[]>`
          select ${counts} from ${t('suppression')} s where ${optOut} and s.ts < ${from}`,
        sql<{ day: string; count: number; bounced: number }[]>`
          select ${day('s.ts')} as day, ${counts} from ${t('suppression')} s
          where ${optOut} and s.ts >= ${from} and s.ts < ${to} group by 1`,
        sql<{ day: string }[]>`
          select to_char(d, 'YYYY-MM-DD') as day
          from generate_series(${range.from}::date, ${range.to}::date, '1 day'::interval) d`,
      ]);
      let suppressed = before.at(0)?.count ?? 0;
      let suppressedBounced = before.at(0)?.bounced ?? 0;
      const read = (key: string | null) => {
        const row = messages.find((entry) => entry.day === key);
        return {
          sent: row?.sent ?? 0,
          delivered: row?.delivered ?? 0,
          bouncedHard: null,
          bouncedSoft: null,
          complained: null,
          unsubscribed: row?.unsubscribed ?? 0,
        };
      };
      const days = calendar.map(({ day: date }) => {
        const row = added.find((entry) => entry.day === date);
        suppressed += row?.count ?? 0;
        suppressedBounced += row?.bounced ?? 0;
        return Object.assign(read(date), { suppressed, suppressedBounced, date });
      });
      return {
        totals: Object.assign(read(null), { suppressed, suppressedBounced }),
        days,
        timeZone,
        ...(clock === undefined ? {} : { journeyClock: clock }),
      };
    },

    async nodeStats(workflow) {
      const rows = await sql<{ node_id: string; users: number }[]>`
        select node_id, count(*)::int as users from ${t('instance')}
        where workflow = ${workflow} and status = 'running' and node_id is not null
        group by node_id`;
      return Object.fromEntries(rows.map((row) => [row.node_id, row.users]));
    },

    async metrics(workflow, query) {
      const { local, realRange } = await openClock();
      const { from, to } = realRange(query);
      const unit: Granularity = query.granularity;
      const bucket = (column: string) =>
        sql`to_char(date_trunc(${unit}, ${local(column)}), 'YYYY-MM-DD')`;
      const [messages, cohorts, buckets] = await Promise.all([
        sql<
          {
            day: string;
            sent: number;
            delivered: number;
            opened: number;
            opened_human: number;
            clicked: number;
            clicked_human: number;
          }[]
        >`
          with m as (
            select * from ${t('message')} m
            where m.workflow = ${workflow} and ${notSkipped()}
              and ${query.channel === undefined ? toPerson : channelFilter(query.channel)}
          ),
          events as (
            select ${bucket('sent_at')} as day, 'sent' as kind, false as human from m
              where sent_at >= ${from} and sent_at < ${to}
            union all select ${bucket('delivered_at')}, 'delivered', false from m
              where ${reached} is not null and delivered_at >= ${from} and delivered_at < ${to}
            -- Opens and clicks count against the bucket the message was delivered in (its cohort),
            -- not the day they happened: the rates drawn are opened / delivered, and an open
            -- counted on another day than its delivery reads as 160% on a quiet day
            union all select ${bucket('delivered_at')}, 'opened', human_opened_at is not null from m
              where opened_at is not null and ${reached} is not null and delivered_at >= ${from} and delivered_at < ${to}
            union all select ${bucket('delivered_at')}, 'clicked', human_clicked_at is not null from m
              where clicked_at is not null and ${reached} is not null and delivered_at >= ${from} and delivered_at < ${to}
          )
          select day,
            count(*) filter (where kind = 'sent')::int as sent,
            count(*) filter (where kind = 'delivered')::int as delivered,
            count(*) filter (where kind = 'opened')::int as opened,
            count(*) filter (where kind = 'opened' and human)::int as opened_human,
            count(*) filter (where kind = 'clicked')::int as clicked,
            count(*) filter (where kind = 'clicked' and human)::int as clicked_human
          from events group by day`,
        // Users by the bucket they entered in, and how many of each cohort reached the goal: the
        // conversion rate is a share of one group of people, so it stays within 100%
        sql<{ day: string; entered: number; converted: number }[]>`
          select ${bucket('entered_at')} as day, count(*)::int as entered,
            count(*) filter (where ${converted})::int as converted
          from ${t('instance')}
          where workflow = ${workflow} and entered_at >= ${from} and entered_at < ${to}
          group by 1`,
        sql<{ day: string }[]>`
          select to_char(d, 'YYYY-MM-DD') as day
          from generate_series(date_trunc(${unit}, ${query.from}::date), ${query.to}::date, ${`1 ${unit}`}::interval) d`,
      ]);
      return buckets.map(({ day }) => {
        const m = messages.find((row) => row.day === day);
        const opened = m?.opened ?? 0;
        const clicked = m?.clicked ?? 0;
        const cohort = cohorts.find((row) => row.day === day);
        return {
          date: day,
          sent: m?.sent ?? 0,
          delivered: m?.delivered ?? 0,
          opened,
          openedHuman: m?.opened_human ?? 0,
          openedMachine: opened - (m?.opened_human ?? 0),
          clicked,
          clickedHuman: m?.clicked_human ?? 0,
          clickedMachine: clicked - (m?.clicked_human ?? 0),
          entered: cohort?.entered ?? 0,
          converted: cohort?.converted ?? 0,
        };
      });
    },

    async links(workflow, query) {
      const { realRange } = await openClock();
      const { from, to } = realRange(query);
      return sql<{ url: string; clicks: number }[]>`
        select c.url, count(*)::int as clicks
        from ${t('message_click')} c
        join ${t('message')} m on m.id = c.message_id
        join ${t('message_link')} l on l.message_id = c.message_id and l.position = c.position
        where m.workflow = ${workflow} and ${channelFilter(query.channel)}
          and c.clicked_at >= ${from} and c.clicked_at < ${to}
          -- People's clicks only: a scanner follows every link, the footer's included
          and not c.machine
          -- Links of the content only: following the unsubscribe link is not engagement
          and l.purpose is null
        group by c.url order by clicks desc limit 50`;
    },

    async messages(workflow, query) {
      const { realRange } = await openClock();
      const { from, to } = realRange(query);
      const inRange = sql`m.workflow = ${workflow} and ${channelFilter(query.channel)}
          and m.sent_at >= ${from} and m.sent_at < ${to}`;
      const [copies, skips] = await Promise.all([
        sql<
          {
            nodeId: string;
            template: string;
            channel: MessageStat['channel'];
            sent: number;
            delivered: number;
            opened: number;
            clicked: number;
            unsubscribed: number;
          }[]
        >`
          select node_id as "nodeId", template, channel,
            count(*) filter (where ${notSkipped()})::int as sent,
            count(${reached})::int as delivered,
            count(opened_at) filter (where ${reached} is not null)::int as opened,
            count(clicked_at) filter (where ${reached} is not null)::int as clicked,
            count(unsubscribed_at)::int as unsubscribed
          from ${t('message')} m where ${inRange}
          group by node_id, template, channel order by node_id, channel`,
        // Per send site, not per channel: a skipped person has no platform, and the share is of
        // the people the step reached, once each however many devices they had
        sql<
          {
            nodeId: string;
            template: string;
            noDevice: number;
            optedOut: number;
            reached: number;
          }[]
        >`
          select node_id as "nodeId", template,
            count(*) filter (where undelivered_reason = 'no_device')::int as "noDevice",
            count(*) filter (where undelivered_reason = 'opted_out')::int as "optedOut",
            count(distinct subject_id)::int as reached
          from ${t('message')} m where ${inRange}
          group by node_id, template having count(*) filter (where ${isSkipped}) > 0`,
      ]);
      return withSkips(copies, skips);
    },

    async search(kind, text) {
      const rows = await sql<{ id: string; texts: string[]; matched: boolean }[]>`
        select id, to_json(texts) as texts, exists (
          select 1 from unnest(texts) held where held ilike ${likeContains(text.trim())}) as matched
        from (${searchable[kind]}) s`;
      return {
        matched: rows.filter((row) => row.matched).map((row) => row.id),
        searched: Object.fromEntries(rows.map((row) => [row.id, row.texts])),
      };
    },

    async segments() {
      const { local, realRange, lastDays } = await openClock();
      const days = lastDays();
      const window = realRange({ from: days[0] ?? '', to: days.at(-1) ?? '' });
      const [sizes, baselines, snapshots] = await Promise.all([
        sql<{ id: string; size: number }[]>`
          select s.id, count(m.subject_id)::int as size
          from ${t('segment')} s
          left join ${t('segment_member')} m on m.segment = s.id
          group by s.id`,
        // Carry-forward baseline: the latest snapshot before the 14-day window starts
        sql<{ id: string; size: number }[]>`
          select distinct on (segment) segment as id, size
          from ${t('segment_snapshot')}
          where taken_at < ${window.from}
          order by segment, taken_at desc`,
        // The last snapshot of each journey day inside the 14-day window
        sql<{ id: string; day: string; size: number }[]>`
          select distinct on (segment, day) segment as id, day, size from (
            select segment, size, taken_at, to_char(${local('taken_at')}, 'YYYY-MM-DD') as day
            from ${t('segment_snapshot')}
            where taken_at >= ${window.from} and taken_at < ${window.to}
          ) s order by segment, day, taken_at desc`,
      ]);
      const baselineById = new Map(baselines.map((row) => [row.id, row.size]));
      return sizes.map(({ id, size }) => {
        let last = baselineById.get(id) ?? 0;
        const series = days.map((day) => {
          last = snapshots.find((s) => s.id === id && s.day === day)?.size ?? last;
          return last;
        });
        // Today is the size right now: a sweep since the last activity falls past the window
        series[series.length - 1] = size;
        return { id, size, series };
      });
    },

    async segment(id, range) {
      const { local, realRange } = await openClock();
      const { from, to } = realRange(range);
      const member = sql`select subject_id from ${t('segment_member')} where segment = ${id}`;
      /** Not switched off as a whole: opting out of one topic leaves the channel open. */
      const open = (channel: string) => sql`not exists (
        select 1 from ${t('suppression')} s
        where s.subject_id = m.subject_id and s.channel = ${channel} and s.topic is null)`;
      const [now, baseline, snapshots, joined, messages, calendar] = await Promise.all([
        sql<SegmentStats['now'][]>`
          select count(*)::int as size,
            (select count(*)::int from ${t('profile')}) as everyone,
            count(*) filter (where exists (select 1 from ${t('instance')} i
              where i.subject_id = m.subject_id and i.status = 'running'))::int as active,
            count(*) filter (where
              (exists (select 1 from ${t('profile')} p
                where p.subject_id = m.subject_id and coalesce(p.props->>'email', '') <> '')
                and ${open('email')})
              or (exists (select 1 from ${t('device')} d where d.subject_id = m.subject_id)
                and ${open('push')}))::int as reachable,
            count(*) filter (where exists (select 1 from ${t('suppression')} s
              where s.subject_id = m.subject_id))::int as "optedOut"
          from (${member}) m`,
        sql<{ size: number }[]>`
          select size from ${t('segment_snapshot')}
          where segment = ${id} and taken_at < ${from} order by taken_at desc limit 1`,
        sql<{ day: string; size: number }[]>`
          select distinct on (day) day, size from (
            select size, taken_at, to_char(${local('taken_at')}, 'YYYY-MM-DD') as day
            from ${t('segment_snapshot')}
            where segment = ${id} and taken_at >= ${from} and taken_at < ${to}
          ) s order by day, taken_at desc`,
        sql<{ day: string; joined: number }[]>`
          select day, count(*)::int as joined from (
            select to_char(${local('ts')}, 'YYYY-MM-DD') as day from ${t('segment_member')}
            where segment = ${id} and ts >= ${from} and ts < ${to}
          ) j group by day`,
        // Opens and clicks count on the day of their delivery, as in `metrics`: a rate of one cohort
        sql<{ day: string; delivered: number; opened: number; clicked: number }[]>`
          select day, count(*)::int as delivered, count(opened_at)::int as opened,
            count(clicked_at)::int as clicked
          from (
            select to_char(${local('delivered_at')}, 'YYYY-MM-DD') as day, opened_at, clicked_at
            from ${t('message')} m
            where subject_id in (${member}) and ${toPerson} and ${reached} is not null
              and delivered_at >= ${from} and delivered_at < ${to}
          ) d group by day`,
        sql<{ day: string }[]>`
          select to_char(d, 'YYYY-MM-DD') as day
          from generate_series(${range.from}::date, ${range.to}::date, '1 day'::interval) d`,
      ]);
      const current = now.at(0) ?? { size: 0, everyone: 0, active: 0, reachable: 0, optedOut: 0 };
      const today = localDate(Date.now());
      // Carried forward between snapshots; today is the size right now
      let size: number | null = baseline.at(0)?.size ?? null;
      const totals: SegmentTotals = { size, joined: 0, delivered: 0, opened: 0, clicked: 0 };
      const days = calendar.map(({ day: date }) => {
        size =
          date === today ? current.size : (snapshots.find((s) => s.day === date)?.size ?? size);
        const sent = messages.find((row) => row.day === date);
        const row = {
          date,
          size,
          joined: joined.find((j) => j.day === date)?.joined ?? 0,
          delivered: sent?.delivered ?? 0,
          opened: sent?.opened ?? 0,
          clicked: sent?.clicked ?? 0,
        };
        totals.size = size;
        totals.joined += row.joined;
        totals.delivered += row.delivered;
        totals.opened += row.opened;
        totals.clicked += row.clicked;
        return row;
      });
      return { now: current, totals, days };
    },

    async people({ limit, offset, search, segment, emailStatus: status }) {
      const { onJourneyClock } = await openClock();
      const emailFilter = parseEmailStatusFilter(status);
      const where = peopleWhere(search, segment, emailFilter);
      // Narrowed by the segment alone, its members are counted on their own table (its key
      // leads with the segment) instead of probing it once per profile. A member always has a
      // profile row: the sweep enters only users the engine knows
      const count =
        segment !== undefined && (search?.trim() ?? '') === '' && emailFilter === undefined
          ? sql<{ total: number }[]>`
              select count(*)::int as total from ${t('segment_member')} m
              where m.segment = ${segment}
                and exists (select 1 from ${t('profile')} p where p.subject_id = m.subject_id)`
          : sql<{ total: number }[]>`
              select count(*)::int as total from ${t('profile')} p where ${where}`;
      // Both at once: each is a round trip, and to a database far away that is most of the wait
      const [counts, rows] = await Promise.all([
        count,
        personRows(onJourneyClock, where, limit, offset),
      ]);
      return { total: counts.at(0)?.total ?? 0, people: rows };
    },

    async person(id) {
      const { onJourneyClock } = await openClock();
      const rows = await personRows(onJourneyClock, sql`p.subject_id = ${subjectOf(id)}`, 1, 0);
      return rows.at(0) ?? null;
    },

    async devices(emailOrId) {
      const { onJourneyClock } = await openClock();
      const wanted = emailOrId.trim();
      const rows = await sql<
        {
          id: string;
          name: string | null;
          email: string | null;
          token: string | null;
          platform: string | null;
          updated_at: Date | null;
        }[]
      >`
        with owner as (
          select ui.subject_id from ${t('identity')} ui where ui.kind = 'user' and ui.value = ${wanted}
          union
          select p.subject_id from ${t('profile')} p where lower(p.props->>'email') = lower(${wanted})
          union
          -- A visitor nobody signed in as is shown by their subject id, and found by it
          select p.subject_id from ${t('profile')} p where p.subject_id = ${subjectOf(wanted)}
        )
        select ${userIdOf(sql`o.subject_id`)} as id, p.props->>'name' as name,
          p.props->>'email' as email, d.token, d.platform,
          ${onJourneyClock(sql`d.updated_at`)} as updated_at
        from owner o
        left join ${t('profile')} p on p.subject_id = o.subject_id
        left join ${t('device')} d on d.subject_id = o.subject_id
        order by d.updated_at desc nulls last, d.token`;
      const owners = new Map<string, DeviceOwner>();
      for (const row of rows) {
        const owner = owners.get(row.id) ?? {
          id: row.id,
          ...(row.name === null ? {} : { name: row.name }),
          ...(row.email === null ? {} : { email: row.email }),
          devices: [],
        };
        owners.set(row.id, owner);
        if (row.token === null || row.platform === null) continue;
        owner.devices.push({
          token: row.token,
          platform: row.platform,
          ...(row.updated_at === null ? {} : { updatedAt: new Date(row.updated_at).toISOString() }),
        });
      }
      return [...owners.values()];
    },

    async messageLog({ limit, offset, search, channel, status }) {
      const where = messageLogWhere(search, channel, status);
      const { onJourneyClock } = await openClock();
      // Newest first by the primary key: a copy's id is a UUID v7 minted when it was sent
      const [counts, rows] = await Promise.all([
        sql<{ total: number }[]>`select count(*)::int as total from ${messageFrom} where ${where}`,
        sql<MessageRow[]>`select ${messageColumns(onJourneyClock)} from ${messageFrom}
          where ${where} order by m.id desc limit ${limit} offset ${offset}`,
      ]);
      return { total: counts.at(0)?.total ?? 0, messages: rows.map(messageEntry) };
    },

    async message(id) {
      // Not a UUID: no such copy, rather than a cast error from Postgres
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
      const { onJourneyClock } = await openClock();
      const rows = await sql<
        (MessageRow & {
          delivered_at: Date | null;
          provider_message_id: string | null;
          topic: string | null;
          unsubscribed_at: Date | null;
          content: MessageContentView | string | null;
        })[]
      >`select ${messageColumns(onJourneyClock)}, ${onJourneyClock(sql`m.delivered_at`)} as delivered_at,
          m.provider_message_id, m.topic, ${onJourneyClock(sql`m.unsubscribed_at`)} as unsubscribed_at,
          c.content
        from ${messageFrom} where m.id = ${id}::uuid`;
      const row = rows.at(0);
      if (row === undefined) return null;
      const content = typeof row.content === 'string' ? JSON.parse(row.content) : row.content;
      const detail: MessageDetail = {
        ...messageEntry(row),
        deliveredAt: row.delivered_at === null ? null : new Date(row.delivered_at).toISOString(),
        providerMessageId: row.provider_message_id,
        topic: row.topic,
        unsubscribedAt:
          row.unsubscribed_at === null ? null : new Date(row.unsubscribed_at).toISOString(),
        content: content as MessageContentView | null,
      };
      return detail;
    },

    async timeline(id) {
      const subject = subjectOf(id);
      const { onJourneyClock } = await openClock();
      const at = (column: postgres.PendingQuery<postgres.Row[]>) => onJourneyClock(column);
      const iso = (value: Date | string) => new Date(value).toISOString();
      const [events, instances, messages, opens, clicks, suppressions, devices] = await Promise.all(
        [
          sql<{ at: Date; name: string; payload: Record<string, unknown> | null }[]>`
          select ${at(sql`ts`)} as at, name, payload from ${t('event')}
          where subject_id = ${subject} order by ts desc limit ${TIMELINE_LIMIT}`,
          sql<
            {
              instance_id: string;
              workflow: string;
              entered_at: Date;
              converted_at: Date | null;
              finished_at: Date | null;
              status: string;
              converted: boolean;
            }[]
          >`
          select instance_id, workflow, ${at(sql`entered_at`)} as entered_at,
            ${at(sql`converted_at`)} as converted_at, ${at(sql`finished_at`)} as finished_at, status,
            ${converted} as converted
          from ${t('instance')} where subject_id = ${subject}
          order by entered_at desc limit ${TIMELINE_LIMIT}`,
          sql<
            {
              id: string;
              at: Date;
              workflow: string;
              template: string;
              channel: string;
              node_id: string;
              delivered: boolean;
              reason: string | null;
            }[]
          >`
          select id, ${at(sql`sent_at`)} as at, workflow, template, channel, node_id,
            ${reached} is not null as delivered, undelivered_reason as reason
          from ${t('message')} m where subject_id = ${subject}
          order by sent_at desc limit ${TIMELINE_LIMIT}`,
          sql<
            {
              at: Date;
              template: string;
              channel: string;
              machine: boolean;
              user_agent: string | null;
              country: string | null;
            }[]
          >`
          select ${at(sql`o.opened_at`)} as at, m.template, m.channel, o.machine,
            o.user_agent, o.country
          from ${t('message_open')} o join ${t('message')} m on m.id = o.message_id
          where m.subject_id = ${subject} order by o.opened_at desc limit ${TIMELINE_LIMIT}`,
          sql<{ at: Date; template: string; url: string; machine: boolean }[]>`
          select ${at(sql`c.clicked_at`)} as at, m.template, c.url, c.machine
          from ${t('message_click')} c join ${t('message')} m on m.id = c.message_id
          where m.subject_id = ${subject} order by c.clicked_at desc limit ${TIMELINE_LIMIT}`,
          sql<{ at: Date; channel: string; topic: string | null }[]>`
          select ${at(sql`ts`)} as at, channel, topic from ${t('suppression')}
          where subject_id = ${subject}`,
          sql<{ at: Date; platform: string; token: string }[]>`
          select ${at(sql`created_at`)} as at, platform, token from ${t('device')}
          where subject_id = ${subject}`,
        ]
      );
      const name = (workflow: string) => workflowNames.get(workflow) ?? workflow;
      const items: TimelineItem[] = [
        ...events.map((row): TimelineItem => ({
          kind: 'event',
          at: iso(row.at),
          name: row.name,
          payload: row.payload ?? {},
        })),
        ...instances.flatMap((row): TimelineItem[] => {
          const entered: TimelineItem = {
            kind: 'entered',
            at: iso(row.entered_at),
            workflow: row.workflow,
            name: name(row.workflow),
            instanceId: row.instance_id,
          };
          const run: TimelineItem[] = [entered];
          if (row.converted_at !== null && row.status !== 'goal') {
            run.push({
              kind: 'converted',
              at: iso(row.converted_at),
              workflow: row.workflow,
              name: name(row.workflow),
            });
          }
          if (row.finished_at !== null && row.status !== 'running') {
            run.push({
              kind: 'finished',
              at: iso(row.finished_at),
              workflow: row.workflow,
              name: name(row.workflow),
              status: row.status,
              converted: row.converted,
            });
          }
          return run;
        }),
        ...messages.map((row): TimelineItem => ({
          kind: 'message',
          at: iso(row.at),
          workflow: row.workflow,
          template: row.template,
          channel: row.channel,
          nodeId: row.node_id,
          messageId: row.id,
          status: row.delivered
            ? 'delivered'
            : row.reason === null
              ? 'sent'
              : (SKIP_REASONS as readonly string[]).includes(row.reason)
                ? 'skipped'
                : 'undelivered',
          reason: row.reason,
        })),
        ...opens.map((row): TimelineItem => ({
          kind: 'opened',
          at: iso(row.at),
          template: row.template,
          channel: row.channel,
          machine: row.machine,
          userAgent: row.user_agent,
          country: row.country,
        })),
        ...clicks.map((row): TimelineItem => ({
          kind: 'clicked',
          at: iso(row.at),
          template: row.template,
          url: row.url,
          machine: row.machine,
        })),
        ...suppressions.map((row): TimelineItem => ({
          kind: 'unsubscribed',
          at: iso(row.at),
          template: row.channel,
          topic: row.topic,
        })),
        ...devices.map((row): TimelineItem => ({
          kind: 'device',
          at: iso(row.at),
          platform: row.platform,
          token: row.token,
        })),
      ];
      // Newest first; at the same instant the effect reads above its cause (a message above
      // the entry that sent it), as a newest-first list should
      return items
        .map((item, index) => ({ item, index }))
        .sort((a, b) => b.item.at.localeCompare(a.item.at) || b.index - a.index)
        .map(({ item }) => item);
    },

    async profiles(segment, { limit, offset }) {
      const { onJourneyClock } = await openClock();
      // "Created" is the user's first event: the engine knows nothing older about them
      const [counts, rows] = await Promise.all([
        sql<{ total: number }[]>`
          select count(*)::int as total from ${t('segment_member')} where segment = ${segment}`,
        sql<{ id: string; props: Record<string, unknown> | null; created_at: Date | null }[]>`
        select ${userIdOf(sql`m.subject_id`)} as id, p.props,
          ${onJourneyClock(sql`first_event.ts`)} as created_at
        from ${t('segment_member')} m
        left join ${t('profile')} p on p.subject_id = m.subject_id
        left join lateral (
          select min(ts) as ts from ${t('event')} e where e.subject_id = m.subject_id
        ) first_event on true
        where m.segment = ${segment}
        order by m.ts desc, m.subject_id
        limit ${limit} offset ${offset}`,
      ]);
      const count = counts.at(0);
      return {
        total: count?.total ?? 0,
        profiles: rows.map(({ id, props, created_at }) => {
          const { email, ...properties } = props ?? {};
          const profile: { id: string; email?: string; createdAt?: string } & {
            properties: Record<string, unknown>;
          } = { id, properties };
          if (typeof email === 'string') profile.email = email;
          if (created_at !== null) profile.createdAt = new Date(created_at).toISOString();
          return profile;
        }),
      };
    },
  });
}

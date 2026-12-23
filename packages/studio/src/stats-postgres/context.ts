import type postgres from 'postgres';
import { DEFAULT_SCHEMA } from 'sendwend/store';
import {
  type EmailSubscriptionStatus,
  type MessageLogEntry,
  type MessageLogStatus,
  type MetricChannel,
  type Person,
  type SearchKind,
  type StatsRange,
  parseMessageLogChannel,
  parseMessageLogStatus,
  searchWords,
} from '../config';
import type { PostgresStatsOptions } from '../postgres';
import { pool } from './pool';
import { SKIP_REASONS, addDays, likeContains, statsTimeScale } from './shared';

export interface MessageRow {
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

/** What every query reads: the pool, the schema's tables, the clock and the shared SQL fragments. */
export function createContext(options: PostgresStatsOptions) {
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

  return {
    options,
    sql,
    schema,
    t,
    scale,
    timeZone,
    readAnchor,
    localDate,
    startOfLocalDay,
    openClock,
    reached,
    converted,
    toPerson,
    notSkipped,
    isSkipped,
    channelFilter,
    userIdOf,
    subjectOf,
    workflowNames,
    emailOptOut,
    emailStatus,
    peopleWhere,
    statusOf,
    messageLogWhere,
    messageFrom,
    messageColumns,
    messageEntry,
    deployed,
    searchable,
    personRows,
  };
}

export type StatsContext = ReturnType<typeof createContext>;

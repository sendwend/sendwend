import type { Granularity, PerformanceTotals, StatsSource } from '../config';
import type { StatsContext } from './context';
import { uuidFloor } from './shared';

/** The workflow numbers: the home page's reports, performance and deliverability, and each node's stats, metrics and links. */
export function reportsQueries(ctx: StatsContext) {
  const { sql, t, timeZone, openClock, reached, converted, toPerson, notSkipped, channelFilter } =
    ctx;
  return {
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
  } satisfies Partial<StatsSource>;
}

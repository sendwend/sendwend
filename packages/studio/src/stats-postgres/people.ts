import type postgres from 'postgres';
import {
  type DeviceOwner,
  type SegmentStats,
  type SegmentTotals,
  type StatsSource,
  type TimelineItem,
  parseEmailStatusFilter,
} from '../config';
import type { StatsContext } from './context';
import { SKIP_REASONS, TIMELINE_LIMIT, likeContains } from './shared';

/** People and segments: search, profiles, devices and a person's timeline. */
export function peopleQueries(ctx: StatsContext) {
  const {
    sql,
    t,
    localDate,
    openClock,
    reached,
    converted,
    toPerson,
    userIdOf,
    subjectOf,
    workflowNames,
    peopleWhere,
    searchable,
    personRows,
  } = ctx;
  return {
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
  } satisfies Partial<StatsSource>;
}

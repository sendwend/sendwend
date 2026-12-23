import type { MessageContentView, MessageDetail, MessageStat, StatsSource } from '../config';
import type { MessageRow, StatsContext } from './context';
import { withSkips } from './shared';

/** The message log, one message's detail, and the messages a node sent. */
export function messagesQueries(ctx: StatsContext) {
  const {
    sql,
    t,
    openClock,
    reached,
    notSkipped,
    isSkipped,
    channelFilter,
    messageLogWhere,
    messageFrom,
    messageColumns,
    messageEntry,
  } = ctx;
  return {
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
  } satisfies Partial<StatsSource>;
}

import { postgresJsClient } from 'sendwend/postgres-js';
import { PostgresJourneyStore, broadcastAudienceByTimeZone } from 'sendwend/store';
import type { BroadcastAudience, BroadcastRunReport, StatsSource } from '../config';
import type { StatsContext } from './context';

/** A broadcast's audience, counted the way the engine counts it, and its launches. */
export function broadcastsQueries(ctx: StatsContext) {
  const { options, sql, schema, t } = ctx;
  return {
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
  } satisfies Partial<StatsSource>;
}

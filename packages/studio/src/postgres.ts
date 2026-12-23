import type { JourneyConfig } from 'sendwend';
import { type StatsSource, defineStats } from './config';
import { broadcastsQueries } from './stats-postgres/broadcasts';
import { createContext } from './stats-postgres/context';
import { messagesQueries } from './stats-postgres/messages';
import { peopleQueries } from './stats-postgres/people';
import { reportsQueries } from './stats-postgres/reports';

export { likeContains, statsTimeScale, uuidFloor, withSkips } from './stats-postgres/shared';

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

export function postgresStats(options: PostgresStatsOptions): StatsSource {
  const ctx = createContext(options);
  return defineStats({
    ...reportsQueries(ctx),
    ...broadcastsQueries(ctx),
    ...messagesQueries(ctx),
    ...peopleQueries(ctx),
  });
}

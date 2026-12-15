import { postgresStats } from '@sendwend/studio/postgres';
import config from './workflow.config';

/**
 * The Studio's numbers, read straight from the quickstart's Postgres: reports, People, a
 * person's timeline. `development` is the environment the host writes under (`pnpm dev`), so
 * its fast-forwarded time reads back as journey days. `pnpm backfill` writes real dates, so
 * `pnpm studio:backfill` reads them as `production`.
 */
export default postgresStats({
  config,
  connectionString: process.env.DATABASE_URL ?? 'postgres://postgres:pw@localhost:54321/workflow',
  environment: process.env.STATS_ENVIRONMENT ?? 'development',
});

import { type JourneyEnv, emailTransport, journeyWorker } from 'sendwend/cloudflare';
import { postgresJsStore } from 'sendwend/postgres-js';
import config from '../workflow.config';

/**
 * The whole host in one call: the Postgres store through the `HYPERDRIVE` binding (locally a
 * docker Postgres, `pnpm db:up`), emails through the `EMAIL` send_email binding (local dev
 * writes them to files), the demo's custom action, and the bundle each version makes live by
 * itself. Email previews: `GET /preview/<key>?props=<JSON>`.
 *
 * The email transport is chosen here, not by the runtime: import `emailTransport` from
 * `sendwend/resend` to send through Resend, or from `sendwend/transports/ses` for SES.
 */
interface Env extends JourneyEnv {
  HYPERDRIVE: { connectionString: string };
  EMAIL: NonNullable<JourneyEnv['EMAIL']>;
}

const journeys = journeyWorker<Env>({
  config,
  store: (env, database) => postgresJsStore(env.HYPERDRIVE.connectionString, database),
  email: (env) => emailTransport({ binding: env.EMAIL }),
});

export const DemoJourneyRunner = journeys.Runner;

export default { fetch: journeys.fetch, scheduled: journeys.scheduled };

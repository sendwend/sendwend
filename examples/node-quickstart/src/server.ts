import { journeyNode } from 'sendwend/node';
import { postgresJsPool } from 'sendwend/postgres-js';
import config from '../workflow.config';

const pool = postgresJsPool(
  process.env.DATABASE_URL ?? 'postgres://postgres:pw@localhost:54321/workflow'
);

const journeys = journeyNode({
  config,
  sql: pool,
  env: { ENVIRONMENT: 'development', ...process.env },
  // No email provider needed to try it: print each email instead of sending it.
  // In production use sesEmailTransport (sendwend/transports/ses) or Cloudflare Email.
  email: () => ({
    async send(message) {
      console.log(`\n✉️  to ${message.to}: "${message.subject}"`);
      return {};
    },
  }),
  sweepMs: 10_000,
});

await journeys.start({ port: 8787 });
// Without `version`, a fresh bundle goes live through POST /bundle/deploy
const deployed = await journeys.fetch(
  new Request('http://localhost/bundle/deploy', { method: 'POST' })
);
console.log(`Sendwend listening on http://localhost:8787 (deploy: ${deployed.status})`);

const shutdown = async () => {
  await journeys.stop();
  await pool.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());

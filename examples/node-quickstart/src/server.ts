import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { journeyNode } from 'sendwend/node';
import { postgresJsPool } from 'sendwend/postgres-js';
import config from '../workflow.config';

const pool = postgresJsPool(
  process.env.DATABASE_URL ?? 'postgres://postgres:pw@localhost:54321/workflow'
);

/** Stands in for Slack and Discord: prints what is posted to it, on a port of its own. */
async function startPrinter() {
  const server = createServer((request, response) => {
    void text(request).then((body) => {
      console.log(`\n💬 to ${request.url?.slice(1)}: ${body}`);
      response.end('ok');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, 'localhost', resolve);
  });
  return { server, url: `http://localhost:${(server.address() as AddressInfo).port}` };
}

// No Slack or Discord webhook needed either: a channel without one is printed too
const { WEBHOOK_SLACK_TEAM: slack, WEBHOOK_DISCORD_COMMUNITY: discord } = process.env;
const printer = slack && discord ? undefined : await startPrinter();

const env = {
  ENVIRONMENT: 'development',
  ...process.env,
  WEBHOOK_SLACK_TEAM: slack || `${printer?.url}/slack`,
  WEBHOOK_DISCORD_COMMUNITY: discord || `${printer?.url}/discord`,
};

const journeys = journeyNode({
  config,
  sql: pool,
  // Pushes need a device (POST /devices) and Apple or Google credentials: with no device, none is sent
  env,
  // No email provider needed to try it: print each email instead of sending it.
  // In production use emailTransport from sendwend/resend, or from sendwend/transports/ses (SES).
  email: () => ({
    async send(message) {
      console.log(`\n✉️  to ${message.to}: "${message.subject}"`);
      return {};
    },
  }),
  sweepMs: 10_000,
});

const port = Number(process.env.PORT ?? 8787);
await journeys.start({ port });
// Without `version`, a fresh bundle goes live through POST /bundle/deploy
const deployed = await journeys.fetch(
  new Request('http://localhost/bundle/deploy', { method: 'POST' })
);
console.log(`Sendwend listening on http://localhost:${port} (deploy: ${deployed.status})`);

const shutdown = async () => {
  await journeys.stop();
  printer?.server.close();
  await pool.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());

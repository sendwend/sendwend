import { bindings, defineConfig, exports, triggers } from 'cf/config';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

/**
 * The Worker's Cloudflare config, read by `cf dev`, `cf deploy` and `sendwend dev`/`check-env`.
 * `cf dev` evaluates it in `development` mode and `cf deploy` in `production` mode.
 */
export default defineConfig((ctx) => {
  const production = ctx.mode === 'production';
  return {
    worker: {
      name: 'workflow-engine-demo',
      compatibilityDate: '2026-08-01',
      compatibilityFlags: ['nodejs_compat'],
      entrypoint,
      triggers: [triggers.scheduled({ schedule: '*/15 * * * *' })],
      env: {
        // Development runs open (no API_TOKEN) and in fast-forward. Production needs the secret:
        // `cf deploy --secrets-file <file>` the first time, `cf workers secrets update` after.
        ENVIRONMENT: bindings.text(production ? 'production' : 'development'),
        ...(production ? { API_TOKEN: bindings.secret() } : {}),
        // The engine's Postgres. Locally, `pnpm db:up` starts it in docker and `cf dev` connects
        // straight to it; deployed, the Hyperdrive id names the real database.
        HYPERDRIVE: bindings.hyperdrive({
          id: '<hyperdrive id>',
          dev: { connectionString: 'postgres://postgres:pw@localhost:54320/workflow' },
        }),
        EMAIL: bindings.sendEmail(),
        // The journey Workflow this Worker exports (below), bound under the name JourneyEnv reads.
        JOURNEY: bindings.workflow({
          name: 'journey',
          worker: 'workflow-engine-demo',
          exportName: 'DemoJourneyRunner',
        }),
        CF_VERSION_METADATA: bindings.versionMetadata(),
      },
      exports: {
        DemoJourneyRunner: exports.workflow({ name: 'journey' }),
      },
    },
  };
});

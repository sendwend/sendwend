import { bindings, defineConfig } from '@cloudflare/config';

// A Worker config like the cloudflare-demo's: different values in development and production.
export default defineConfig((ctx) => ({
  worker: {
    name: 'fixture-worker',
    compatibilityDate: '2026-12-01',
    entrypoint: './src/index.ts',
    env: {
      ENVIRONMENT: bindings.text(ctx.mode === 'production' ? 'production' : 'development'),
      WORKFLOW_ORIGIN: bindings.text('https://wf.acme.test/path'),
      LIMITS: bindings.json({ perDay: 3 }),
      ...(ctx.mode === 'production' ? { API_TOKEN: bindings.secret() } : {}),
      HYPERDRIVE: bindings.hyperdrive({
        id: 'hd-id',
        dev: {
          connectionString:
            ctx.mode === 'staging'
              ? 'postgres://u:p@localhost:5432/staging'
              : 'postgres://local/db',
        },
      }),
      EMAIL: bindings.sendEmail(),
    },
  },
}));

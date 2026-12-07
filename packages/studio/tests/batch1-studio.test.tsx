import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'sendwend';
import { generateVapidKeys } from 'sendwend/webpush';
import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { evaluateEnvCheck, formatEnvCheck } from '../src/check-env';
import { STUDIO_FS_DENY, findConfig, findStats, resolveBuiltinStats } from '../src/server';
import {
  parseDevVars,
  readWranglerConfig,
  readWranglerHyperdriveUrl,
  stripJsonc,
} from '../src/wrangler';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sendwend-studio-b1-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('S5a: wrangler JSONC/TOML parsing & built-in stats resolution', () => {
  test('stripJsonc preserves URLs inside strings while removing comments and trailing commas', () => {
    const raw = `{
      // line comment
      "vars": {
        "ENVIRONMENT": "production",
        "WORKFLOW_ORIGIN": "https://wf.acme.test/path", // trailing inline comment
      },
      /* block comment */
      "hyperdrive": [
        {
          "binding": "HYPERDRIVE",
          "localConnectionString": "postgres://user:pass@localhost:5432/app",
        },
      ],
    }`;
    const parsed = JSON.parse(stripJsonc(raw)) as {
      vars: Record<string, string>;
      hyperdrive: Array<{ localConnectionString: string }>;
    };
    expect(parsed.vars.WORKFLOW_ORIGIN).toBe('https://wf.acme.test/path');
    expect(parsed.hyperdrive[0]?.localConnectionString).toBe(
      'postgres://user:pass@localhost:5432/app'
    );
  });

  test('readWranglerConfig reads both jsonc and toml', () => {
    const dir = makeTempDir();
    const jsoncPath = join(dir, 'wrangler.jsonc');
    writeFileSync(
      jsoncPath,
      `{
        "vars": { "ENVIRONMENT": "production" },
        "hyperdrive": [{ "binding": "HD", "localConnectionString": "postgres://u:p@127.0.0.1:5432/db" }]
      }`
    );
    expect(readWranglerHyperdriveUrl(jsoncPath)).toBe('postgres://u:p@127.0.0.1:5432/db');
    expect(readWranglerConfig(jsoncPath).vars).toEqual({ ENVIRONMENT: 'production' });

    const tomlPath = join(dir, 'wrangler.toml');
    writeFileSync(
      tomlPath,
      `
[vars]
ENVIRONMENT = "staging"

[[hyperdrive]]
binding = "HYPERDRIVE"
localConnectionString = "postgres://u:p@localhost:5432/toml_db"
`
    );
    expect(readWranglerHyperdriveUrl(tomlPath)).toBe('postgres://u:p@localhost:5432/toml_db');
    expect(readWranglerConfig(tomlPath).vars).toEqual({ ENVIRONMENT: 'staging' });
  });

  test('resolveBuiltinStats prioritizes --database-url > STATS_DATABASE_URL > --wrangler and sets environment defaults', () => {
    const dir = makeTempDir();
    const wranglerPath = join(dir, 'wrangler.jsonc');
    writeFileSync(
      wranglerPath,
      `{ "hyperdrive": [{ "localConnectionString": "postgres://local/db" }] }`
    );

    // --wrangler defaults to development
    expect(resolveBuiltinStats(dir, { wrangler: './wrangler.jsonc' }, {})).toEqual({
      connectionString: 'postgres://local/db',
      environment: 'development',
    });

    // --env overrides wrangler's development default
    expect(
      resolveBuiltinStats(
        dir,
        { wrangler: './wrangler.jsonc', environment: 'staging', timeZone: 'Asia/Shanghai' },
        {}
      )
    ).toEqual({
      connectionString: 'postgres://local/db',
      environment: 'staging',
      timeZone: 'Asia/Shanghai',
    });

    // STATS_DATABASE_URL defaults to production and wins over --wrangler
    expect(
      resolveBuiltinStats(
        dir,
        { wrangler: './wrangler.jsonc' },
        { STATS_DATABASE_URL: 'postgres://prod/db' }
      )
    ).toEqual({
      connectionString: 'postgres://prod/db',
      environment: 'production',
    });

    // --database-url wins over STATS_DATABASE_URL
    expect(
      resolveBuiltinStats(
        dir,
        { databaseUrl: 'postgres://explicit/db' },
        { STATS_DATABASE_URL: 'postgres://prod/db' }
      )
    ).toEqual({
      connectionString: 'postgres://explicit/db',
      environment: 'production',
    });
  });

  test('parseDevVars parses KEY=value lines and strips quotes & comments', () => {
    expect(
      parseDevVars(`
# comment
API_TOKEN="secret-123"
VAPID_PUBLIC_KEY=abc
EMPTY_LINE=
`)
    ).toEqual({
      API_TOKEN: 'secret-123',
      VAPID_PUBLIC_KEY: 'abc',
      EMPTY_LINE: '',
    });
  });
});

describe('S3: sendwend check-env evaluator', () => {
  const config = defineConfig({
    workflows: [],
    push: {
      apns: { topic: 'io.acme.app', keyId: 'KEY1234567', teamId: 'TEAM123456' },
      web: { subject: 'mailto:ops@acme.test' },
    },
  });
  const envSchema = z.object({
    WEBHOOK_DISCORD_ALERTS: z.url(),
    OPTIONAL_FLAG: z.string().optional(),
  });

  test('wrangler mode reports missing built-in + envSchema keys', () => {
    const report = evaluateEnvCheck({
      config,
      envSchema,
      mode: 'production',
      source: 'wrangler',
      availableNames: new Set(['API_TOKEN', 'VAPID_PUBLIC_KEY']),
    });
    expect(report.missing.map((m) => m.name)).toEqual([
      'APNS_PRIVATE_KEY_BASE64',
      'VAPID_PRIVATE_KEY',
      'WEBHOOK_DISCORD_ALERTS',
    ]);
    const formatted = formatEnvCheck(report).join('\n');
    expect(formatted).toContain('APNS_PRIVATE_KEY_BASE64');
    expect(formatted).toContain('WEBHOOK_DISCORD_ALERTS');
  });

  test('local mode validates both presence and values (catches malformed .p8 and URL)', () => {
    const report = evaluateEnvCheck({
      config,
      envSchema,
      mode: 'development',
      source: 'local',
      localEnv: {
        APNS_PRIVATE_KEY_BASE64: Buffer.from('bad').toString('base64'),
        VAPID_PUBLIC_KEY: 'pub',
        VAPID_PRIVATE_KEY: 'priv',
        WEBHOOK_DISCORD_ALERTS: 'not-a-url',
      },
    });
    expect(report.missing).toEqual([]);
    expect(report.issues.some((i) => i.includes('APNS_PRIVATE_KEY_BASE64'))).toBe(true);
    expect(report.issues.some((i) => i.includes('WEBHOOK_DISCORD_ALERTS'))).toBe(true);
  });
});

describe('S5b: vapid-keys generation', () => {
  test('generates base64url P-256 VAPID key pair', async () => {
    const keys = await generateVapidKeys();
    expect(keys.publicKey).toMatch(/^[A-Za-z0-9_-]{80,}$/);
    expect(keys.privateKey).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  });
});

describe('B1e: subdirectory workflow.stats.ts discovery & FS deny', () => {
  test('STUDIO_FS_DENY blocks workflow.stats.* in any subdirectory', () => {
    expect(STUDIO_FS_DENY).toContain('**/workflow.stats.{ts,tsx,js,mjs}');
  });

  test('findStats resolves workflow.stats.ts beside --config directory', () => {
    const root = makeTempDir();
    const sub = join(root, 'apps', 'workflows');
    mkdirSync(sub, { recursive: true });
    const cfg = join(sub, 'workflow.config.ts');
    const stats = join(sub, 'workflow.stats.ts');
    writeFileSync(cfg, 'export default {};');
    writeFileSync(stats, 'export default {};');

    expect(findConfig(root, 'apps/workflows/workflow.config.ts')).toBe(cfg);
    expect(findStats(sub)).toBe(stats);
    expect(findStats(root)).toBeUndefined();
  });
});

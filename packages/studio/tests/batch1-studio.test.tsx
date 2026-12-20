import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'sendwend';
import { generateVapidKeys } from 'sendwend/webpush';
import { afterEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { checkEnv, evaluateEnvCheck, formatEnvCheck, parseSecretList } from '../src/check-env';
import {
  findCloudflareConfig,
  parseDevVars,
  readCloudflareConfig,
  summarizeCloudflareConfig,
} from '../src/cloudflare-config';
import { STUDIO_FS_DENY, findConfig, findStats, resolveBuiltinStats } from '../src/server';

const FIXTURE_DIR = resolve(import.meta.dirname, 'fixtures/cloudflare');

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

describe('S5a: cloudflare.config.ts reading & built-in stats resolution', () => {
  test('summarizeCloudflareConfig keeps text/json vars, secret names and the Hyperdrive dev URL', () => {
    expect(
      summarizeCloudflareConfig({
        worker: {
          name: 'w',
          env: {
            ENVIRONMENT: { type: 'text', value: 'production' },
            LIMITS: { type: 'json', value: { perDay: 3 } },
            API_TOKEN: { type: 'secret' },
            EMAIL: { type: 'send-email' },
            HYPERDRIVE: {
              type: 'hyperdrive',
              id: 'x',
              dev: { connectionString: 'postgres://l/db' },
            },
          },
        },
      })
    ).toEqual({
      name: 'w',
      vars: { ENVIRONMENT: 'production', LIMITS: '{"perDay":3}' },
      secrets: ['API_TOKEN'],
      hyperdriveDevConnectionString: 'postgres://l/db',
    });
    expect(summarizeCloudflareConfig(undefined)).toEqual({ vars: {}, secrets: [] });
  });

  test('readCloudflareConfig evaluates the config in the given mode, as cf does', async () => {
    const path = join(FIXTURE_DIR, 'cloudflare.config.ts');
    const production = await readCloudflareConfig(path, 'production');
    expect(production.name).toBe('fixture-worker');
    expect(production.vars).toEqual({
      ENVIRONMENT: 'production',
      WORKFLOW_ORIGIN: 'https://wf.acme.test/path',
      LIMITS: '{"perDay":3}',
    });
    expect(production.secrets).toEqual(['API_TOKEN']);

    const development = await readCloudflareConfig(path, 'development');
    expect(development.vars.ENVIRONMENT).toBe('development');
    expect(development.secrets).toEqual([]);
    expect(development.hyperdriveDevConnectionString).toBe('postgres://local/db');
  });

  test('findCloudflareConfig prefers --cf-config, then looks in the given directories', () => {
    expect(findCloudflareConfig(FIXTURE_DIR, [FIXTURE_DIR])).toBe(
      join(FIXTURE_DIR, 'cloudflare.config.ts')
    );
    expect(findCloudflareConfig(FIXTURE_DIR, [makeTempDir()])).toBeUndefined();
    expect(() => findCloudflareConfig(FIXTURE_DIR, [], './missing.config.ts')).toThrow(
      /Cloudflare config not found/
    );
  });

  test('a blank --database-url is an unset shell variable, not a database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-blank-'));
    expect(await resolveBuiltinStats(dir, { databaseUrl: '' }, {})).toBeUndefined();
    expect(
      await resolveBuiltinStats(dir, { databaseUrl: ' ' }, { STATS_DATABASE_URL: 'postgres://env' })
    ).toMatchObject({ connectionString: 'postgres://env' });
  });

  test('built-in stats keep their connections warm only when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studio-warm-'));
    const url = { databaseUrl: 'postgres://db' };
    expect(await resolveBuiltinStats(dir, url, {})).not.toHaveProperty('keepWarm');
    expect(await resolveBuiltinStats(dir, { ...url, keepWarm: true }, {})).toMatchObject({
      keepWarm: true,
    });
    expect(await resolveBuiltinStats(dir, url, { STATS_KEEP_WARM: '1' })).toMatchObject({
      keepWarm: true,
    });
  });

  test('resolveBuiltinStats prioritizes --database-url > STATS_DATABASE_URL > --cf-config and sets environment defaults', async () => {
    const dir = FIXTURE_DIR;

    // --cf-config defaults to development
    expect(
      await resolveBuiltinStats(dir, { cloudflareConfig: './cloudflare.config.ts' }, {})
    ).toEqual({
      connectionString: 'postgres://local/db',
      environment: 'development',
    });

    // --env overrides the development default, and the config is evaluated in that mode
    expect(
      await resolveBuiltinStats(
        dir,
        {
          cloudflareConfig: './cloudflare.config.ts',
          environment: 'staging',
          timeZone: 'Asia/Shanghai',
        },
        {}
      )
    ).toEqual({
      connectionString: 'postgres://u:p@localhost:5432/staging',
      environment: 'staging',
      timeZone: 'Asia/Shanghai',
    });

    // STATS_DATABASE_URL defaults to production and wins over --cf-config
    expect(
      await resolveBuiltinStats(
        dir,
        { cloudflareConfig: './cloudflare.config.ts' },
        { STATS_DATABASE_URL: 'postgres://prod/db' }
      )
    ).toEqual({
      connectionString: 'postgres://prod/db',
      environment: 'production',
    });

    // --database-url wins over STATS_DATABASE_URL
    expect(
      await resolveBuiltinStats(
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

  test('cloudflare mode reports missing built-in + envSchema keys', () => {
    const report = evaluateEnvCheck({
      config,
      envSchema,
      mode: 'production',
      source: 'cloudflare',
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
    expect(formatted).toContain('cf workers secrets update VAPID_PRIVATE_KEY --type secret_text');
  });

  test("checkEnv reads cloudflare.config.ts in production mode and lists that Worker's secrets", async () => {
    const asked: Array<{ name?: string; configPath: string }> = [];
    const report = await checkEnv({
      cwd: FIXTURE_DIR,
      listSecrets: (worker) => {
        asked.push(worker);
        return ['API_TOKEN', 'VAPID_PUBLIC_KEY'];
      },
    });
    expect(asked).toEqual([
      { name: 'fixture-worker', configPath: join(FIXTURE_DIR, 'cloudflare.config.ts') },
    ]);
    expect(report.source).toBe('cloudflare');
    expect(report.mode).toBe('production');
    expect(report.missing.map((m) => m.name)).toEqual(['VAPID_PRIVATE_KEY']);
  });

  test('parseSecretList reads cf workers secrets list output, bare or wrapped', () => {
    const list = [
      { name: 'API_TOKEN', type: 'secret_text' },
      { name: 'VAPID_PRIVATE_KEY', type: 'secret_text' },
    ];
    expect(parseSecretList(JSON.stringify(list))).toEqual(['API_TOKEN', 'VAPID_PRIVATE_KEY']);
    expect(parseSecretList(JSON.stringify({ result: list }))).toEqual([
      'API_TOKEN',
      'VAPID_PRIVATE_KEY',
    ]);
    expect(parseSecretList('null')).toEqual([]);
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

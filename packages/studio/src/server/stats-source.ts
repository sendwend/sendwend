import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { isConfig } from 'sendwend';
import type { ViteDevServer } from 'vite';
import { readCloudflareConfig } from '../cloudflare-config';
import type { StatsMethod } from './project';

/**
 * Where the studio's numbers come from: the project's own `workflow.stats.ts`, or the built-in
 * Postgres source, from `--database-url`, `STATS_DATABASE_URL` or a Cloudflare config's Hyperdrive.
 */

/** The stats source's default export, evaluated on the dev server. */
async function loadStats(
  dev: ViteDevServer,
  statsPath: string
): Promise<Partial<Record<StatsMethod, (...args: unknown[]) => unknown>>> {
  const mod = await dev.ssrLoadModule(statsPath);
  const stats: unknown = mod.default;
  if (typeof stats !== 'object' || stats === null) {
    throw new Error(`sendwend: ${statsPath} must default-export defineStats({...})`);
  }
  return stats;
}

export interface BuiltinStatsOptions {
  connectionString: string;
  environment?: string;
  timeZone?: string;
  /** Keep the connections open between pages (`postgresStats`' `keepWarm`); off by default. */
  keepWarm?: boolean;
}

/** The stats source in use, read each time so an edit applies: the project's own, else Postgres. */
export function activeStatsLoader(
  configPath: string,
  statsPath: string | undefined,
  builtinStats: BuiltinStatsOptions | undefined
) {
  return async (
    dev: ViteDevServer
  ): Promise<
    Partial<Record<StatsMethod | 'devices', (...args: unknown[]) => unknown>> | undefined
  > => {
    if (statsPath !== undefined) return loadStats(dev, statsPath);
    if (builtinStats === undefined) return undefined;
    const mod = await dev.ssrLoadModule(configPath);
    if (!isConfig(mod.default)) {
      throw new Error(`sendwend: ${configPath} must \`export default defineConfig({...})\``);
    }
    const { postgresStats } = await import('../postgres');
    return postgresStats({
      config: mod.default,
      connectionString: builtinStats.connectionString,
      ...(builtinStats.environment === undefined ? {} : { environment: builtinStats.environment }),
      ...(builtinStats.timeZone === undefined ? {} : { timeZone: builtinStats.timeZone }),
      keepWarm: builtinStats.keepWarm === true,
    }) as Partial<Record<StatsMethod | 'devices', (...args: unknown[]) => unknown>>;
  };
}

/** Resolve built-in Postgres stats from `--database-url`, `STATS_DATABASE_URL`, or `--cf-config`. */
export async function resolveBuiltinStats(
  cwd: string,
  options: {
    databaseUrl?: string | undefined;
    cloudflareConfig?: string | undefined;
    environment?: string | undefined;
    timeZone?: string | undefined;
    keepWarm?: boolean | undefined;
  },
  env: Record<string, string | undefined> = process.env
): Promise<BuiltinStatsOptions | undefined> {
  const warm = options.keepWarm === true || env.STATS_KEEP_WARM === '1';
  const extra = {
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    ...(warm ? { keepWarm: true } : {}),
  };
  // Blank is an unset variable in the shell, not a database
  if (options.databaseUrl !== undefined && options.databaseUrl.trim().length > 0) {
    return {
      connectionString: options.databaseUrl,
      environment: options.environment ?? 'production',
      ...extra,
    };
  }
  if (env.STATS_DATABASE_URL !== undefined && env.STATS_DATABASE_URL.trim().length > 0) {
    return {
      connectionString: env.STATS_DATABASE_URL,
      environment: options.environment ?? 'production',
      ...extra,
    };
  }
  if (options.cloudflareConfig !== undefined) {
    const configPath = resolve(cwd, options.cloudflareConfig);
    if (!existsSync(configPath)) {
      throw new Error(`sendwend: Cloudflare config not found at ${configPath}`);
    }
    const environment = options.environment ?? 'development';
    // Evaluated like `cf dev` does, so `ctx.mode` branches pick the local database.
    const { hyperdriveDevConnectionString } = await readCloudflareConfig(configPath, environment);
    if (hyperdriveDevConnectionString === undefined) {
      throw new Error(
        `sendwend: no bindings.hyperdrive({ dev: { connectionString } }) found in ${configPath}`
      );
    }
    return {
      connectionString: hyperdriveDevConnectionString,
      environment,
      ...extra,
    };
  }
  return undefined;
}

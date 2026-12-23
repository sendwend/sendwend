import postgres from 'postgres';

/**
 * One pool per database across reloads: the dev server re-evaluates the stats module on every
 * config change, and a pool per evaluation kept its connections open until Postgres ran out.
 */
const pools = ((
  globalThis as { __workflowStatsPools?: Map<string, postgres.Sql> }
).__workflowStatsPools ??= new Map());

/**
 * Connections per pool. A page asks for several things at once (the segment page: its members,
 * its numbers and the segment list), and each opens with every query it needs in flight, so they
 * run side by side instead of waiting on one another; postgres.js queues the rest on these.
 */
const POOL_SIZE = 4;

/** How often a warm pool touches its connections: well inside common idle cut-offs (NAT, proxies). */
const KEEP_WARM_MS = 4 * 60_000;

/** Seconds an idle connection stays open when the pool is not kept warm. */
const IDLE_TIMEOUT_S = 10 * 60;

/** Open every connection of the pool now (one trivial query on each); a failure is left for the next real query to report. */
function warm(sql: postgres.Sql): void {
  for (let i = 0; i < POOL_SIZE; i++) {
    Promise.resolve()
      .then(() => sql`select 1`)
      .catch(() => {});
  }
}

/** The keep-warm timer of each pool, by connection string: one per pool, however often the stats module is evaluated. */
const warmers = ((
  globalThis as { __workflowStatsWarmers?: Map<string, { unref?: () => void }> }
).__workflowStatsWarmers ??= new Map());

/** The pools opened here, the only ones kept warm (one put in `pools` by other means is left alone). */
const opened = ((globalThis as { __workflowStatsOpened?: Set<string> }).__workflowStatsOpened ??=
  new Set());

export function pool(connectionString: string, keepWarm: boolean): postgres.Sql {
  let sql = pools.get(connectionString);
  if (sql === undefined) {
    sql = postgres(connectionString, {
      max: POOL_SIZE,
      idle_timeout: IDLE_TIMEOUT_S,
      fetch_types: false,
    });
    pools.set(connectionString, sql);
    opened.add(connectionString);
  }
  if (!opened.has(connectionString)) return sql;
  // The setting as this evaluation of the stats module has it: a reload may have changed it
  const timer = warmers.get(connectionString);
  if (keepWarm && timer === undefined) {
    warm(sql);
    const started = setInterval(warm, KEEP_WARM_MS, sql) as unknown as { unref?: () => void };
    // Never what keeps the dev server alive
    started.unref?.();
    warmers.set(connectionString, started);
  } else if (!keepWarm && timer !== undefined) {
    clearInterval(timer as unknown as ReturnType<typeof setInterval>);
    warmers.delete(connectionString);
  }
  return sql;
}

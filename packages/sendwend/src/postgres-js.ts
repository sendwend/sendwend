import postgres from 'postgres';
import type { StoreLease } from './store/index';
import {
  PostgresJourneyStore,
  type PostgresJourneyStoreOptions,
  type SqlClientLike,
} from './store/postgres';

/**
 * `sendwend/postgres-js` — the Postgres store over postgres.js
 * (`postgres` is an optional peer dependency; import this subpath only when
 * you use it). On Cloudflare the connection string is Hyperdrive's.
 */

/**
 * A JS array as a Postgres array literal (`{"a","b"}`), one level deep. `sql.unsafe` sends an
 * array parameter as `String(array)` (`a,b`, and `''` for an empty one), which `$1::text[]`
 * rejects with "malformed array literal"; the literal form parses whatever the column type.
 */
export function pgArrayLiteral(
  items: readonly (string | number | bigint | boolean | null | undefined)[]
): string {
  const element = (item: (typeof items)[number]) =>
    item === null || item === undefined
      ? 'NULL'
      : `"${String(item).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  return `{${items.map(element).join(',')}}`;
}

/**
 * Whether a connection string is a Hyperdrive binding's (`<id>.hyperdrive.local`, in production
 * and in local emulation alike): Hyperdrive wants named prepared statements, and caches them.
 */
export function isHyperdrive(connectionString: string): boolean {
  try {
    return new URL(connectionString).hostname.endsWith('.hyperdrive.local');
  } catch {
    return false;
  }
}

/**
 * postgres.js → the store's minimal client. Inside `begin` every statement runs on the
 * transaction client; the store never nests, so an inner `transaction` continues on the same one.
 *
 * `prepare` makes every query a named prepared statement, parsed once per connection: a query
 * with parameters otherwise costs postgres.js a round trip to describe it each time it runs, and
 * cannot be pipelined. Hyperdrive asks for it (with `prepare: false` its transaction pool can pin
 * connections and hang queries); a pooler that does not carry named statements across server
 * connections (PgBouncer before 1.21, or without `max_prepared_statements`) needs it off.
 */
export function postgresJsClient(
  sql: postgres.Sql | postgres.TransactionSql,
  inTransaction = false,
  prepare = false
): SqlClientLike {
  return {
    query: <T>(text: string, params: readonly unknown[] = []) =>
      sql.unsafe(
        text,
        params.map((param) =>
          Array.isArray(param)
            ? pgArrayLiteral(param as Parameters<typeof pgArrayLiteral>[0])
            : param
        ) as never,
        { prepare }
      ) as unknown as Promise<T[]>,
    transaction: <T>(fn: (tx: SqlClientLike) => Promise<T>) =>
      inTransaction
        ? fn(postgresJsClient(sql, true, prepare))
        : ((sql as postgres.Sql).begin((tx) =>
            fn(postgresJsClient(tx, true, prepare))
          ) as Promise<T>),
  };
}

export interface PostgresJsStoreOptions extends PostgresJourneyStoreOptions {
  /**
   * postgres.js options. Defaults suit a Worker with Hyperdrive: one
   * connection per request/run, closed after 2 s idle, no type fetch on
   * connect.
   */
  connection?: postgres.Options<Record<string, never>>;
  /**
   * Run queries as named prepared statements (`postgresJsClient`'s `prepare`). On by default
   * for a Hyperdrive connection string, which Hyperdrive asks for; off otherwise, for poolers
   * that do not carry named statements across connections (RDS Proxy, older PgBouncer).
   */
  prepare?: boolean;
}

/**
 * Open a Postgres-backed store for one request or workflow run. The lease's
 * `close` ends the client — a Worker cannot share a socket across requests,
 * and Hyperdrive keeps the real pool next to the database.
 */
export function postgresJsStore(
  connectionString: string,
  options: PostgresJsStoreOptions = {}
): Required<StoreLease> {
  const { connection, prepare = isHyperdrive(connectionString), ...storeOptions } = options;
  const sql = postgres(connectionString, {
    max: 1,
    // A journey run lives for days: between steps it sleeps or waits, and a run holding its
    // connection through that holds one per sleeping instance — hundreds of them exhaust the
    // database. Idle connections close and the next query opens a fresh one.
    idle_timeout: 2,
    fetch_types: false,
    ...connection,
  });
  return {
    store: new PostgresJourneyStore(postgresJsClient(sql, false, prepare), storeOptions),
    close: () => sql.end({ timeout: 5 }),
  };
}

export interface PostgresJsPoolOptions {
  /** Maximum concurrent connections in the pool (default 10). */
  max?: number;
  /** Idle connection timeout in seconds (default 20). */
  idleTimeout?: number;
  /** Additional postgres.js options. */
  connection?: postgres.Options<Record<string, never>>;
  /** Run queries as named prepared statements (`postgresJsClient`'s `prepare`); off by default. */
  prepare?: boolean;
}

/**
 * Open a pooled `SqlClientLike` for long-lived Node processes (`journeyNode({ sql: pool })`).
 * Unlike `postgresJsStore` (which opens a single connection per Worker request), this keeps a
 * multi-connection pool shared across concurrent workers and HTTP requests; call `close()` on shutdown.
 */
export function postgresJsPool(
  connectionString: string,
  options: PostgresJsPoolOptions = {}
): SqlClientLike & { close(): Promise<void> } {
  const { max = 10, idleTimeout = 20, connection, prepare = false } = options;
  const sql = postgres(connectionString, {
    max,
    idle_timeout: idleTimeout,
    fetch_types: false,
    ...connection,
  });
  const client = postgresJsClient(sql, false, prepare);
  return {
    query: (text, params) => client.query(text, params),
    transaction: (fn) => client.transaction(fn),
    close: () => sql.end({ timeout: 5 }),
  };
}

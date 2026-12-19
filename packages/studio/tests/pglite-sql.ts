import { PGlite } from '@electric-sql/pglite';
import type postgres from 'postgres';
import { renderPostgresDdl } from 'sendwend/store';

/**
 * The part of postgres.js `postgresStats` uses — tagged queries that nest, and `sql('schema.table')`
 * for an identifier — over an embedded Postgres (PGlite), so its SQL runs for real in the suite
 * without a server. Installed as the pool of a made-up connection string, the way
 * `postgresStats` looks its pools up.
 */
interface Fragment {
  readonly strings?: TemplateStringsArray;
  readonly values?: readonly unknown[];
  readonly identifier?: string;
}

const FRAGMENT = Symbol('fragment');

function render(fragment: Fragment, params: unknown[]): string {
  if (fragment.identifier !== undefined) {
    return fragment.identifier
      .split('.')
      .map((part) => `"${part.replaceAll('"', '""')}"`)
      .join('.');
  }
  const strings = fragment.strings ?? [];
  let text = '';
  strings.forEach((part, index) => {
    text += part;
    if (index >= (fragment.values?.length ?? 0)) return;
    const value = fragment.values?.[index];
    if (typeof value === 'object' && value !== null && FRAGMENT in value) {
      text += render((value as { [FRAGMENT]: Fragment })[FRAGMENT], params);
    } else {
      params.push(value);
      text += `$${params.length}`;
    }
  });
  return text;
}

export interface PgliteStats {
  pg: PGlite;
  /** The connection string to pass `postgresStats`; it resolves to this database. */
  connectionString: string;
  close(): Promise<void>;
}

export async function pgliteStatsDatabase(schema = 'workflow'): Promise<PgliteStats> {
  const pg = await PGlite.create();
  await pg.exec(renderPostgresDdl(schema));
  const query = (fragment: Fragment) => {
    const run = () => {
      const params: unknown[] = [];
      const text = render(fragment, params);
      return pg.query(text, params).then((result) => result.rows);
    };
    return {
      [FRAGMENT]: fragment,
      // oxlint-disable-next-line unicorn/no-thenable -- postgres.js queries are lazy thenables
      then: (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
        run().then(resolve, reject),
    };
  };
  const tag = (first: TemplateStringsArray | string, ...values: unknown[]) =>
    typeof first === 'string'
      ? { [FRAGMENT]: { identifier: first } }
      : query({ strings: first, values });
  const connectionString = `pglite://studio-test-${Math.random().toString(36).slice(2)}`;
  const pools = ((
    globalThis as { __workflowStatsPools?: Map<string, postgres.Sql> }
  ).__workflowStatsPools ??= new Map());
  pools.set(connectionString, tag);
  return {
    pg,
    connectionString,
    close: async () => {
      pools.delete(connectionString);
      await pg.close();
    },
  };
}

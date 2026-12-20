import { describe, expect, test, vi } from 'vitest';
import { isHyperdrive, pgArrayLiteral, postgresJsClient } from '../src/postgres-js';

/**
 * The postgres.js wrapper's one piece of logic: array parameters leave as Postgres array
 * literals. `sql.unsafe` would send `String(array)` — `a,b`, and `''` for an empty array —
 * which `= ANY($1::text[])` rejects on a real server (PGlite, the suite's store, serializes
 * arrays itself, so this is what the suite could not see). The round trip against a real
 * Postgres is in `integration/postgres-js-arrays.test.ts`.
 */
describe('pgArrayLiteral', () => {
  test('writes the literal form, empty arrays included', () => {
    expect(pgArrayLiteral([])).toBe('{}');
    expect(pgArrayLiteral(['a'])).toBe('{"a"}');
    expect(pgArrayLiteral(['a', 'b'])).toBe('{"a","b"}');
    expect(pgArrayLiteral([1, 2])).toBe('{"1","2"}');
  });

  test('escapes quotes and backslashes, and keeps nulls', () => {
    expect(pgArrayLiteral(['x"y', 'p,q', 'back\\slash', null])).toBe(
      '{"x\\"y","p,q","back\\\\slash",NULL}'
    );
  });
});

describe('postgresJsClient', () => {
  test('passes scalars through and arrays as literals', async () => {
    const unsafe =
      vi.fn<(text: string, params: unknown[], options: unknown) => Promise<unknown[]>>();
    unsafe.mockResolvedValue([]);
    const client = postgresJsClient({ unsafe } as never);
    await client.query('SELECT $1, $2::text[], $3', ['u1', ['a', 'b'], 7]);
    expect(unsafe).toHaveBeenCalledWith('SELECT $1, $2::text[], $3', ['u1', '{"a","b"}', 7], {
      prepare: false,
    });
  });

  test('prepares its statements when asked, inside a transaction too', async () => {
    const unsafe =
      vi.fn<(text: string, params: unknown[], options: unknown) => Promise<unknown[]>>();
    unsafe.mockResolvedValue([]);
    const sql = { unsafe, begin: (fn: (tx: unknown) => unknown) => fn({ unsafe }) };
    const client = postgresJsClient(sql as never, false, true);
    await client.query('SELECT 1');
    await client.transaction((tx) => tx.query('SELECT 2'));
    expect(unsafe.mock.calls.map((call) => call[2])).toEqual([
      { prepare: true },
      { prepare: true },
    ]);
  });
});

describe('isHyperdrive', () => {
  test("knows a Hyperdrive binding's connection string, and nothing else", () => {
    expect(isHyperdrive('postgresql://u:p@0123abcd.hyperdrive.local:5432/db?sslmode=disable')).toBe(
      true
    );
    expect(isHyperdrive('postgres://u:p@db.example.com:5432/db')).toBe(false);
    expect(isHyperdrive('postgres://u:p@hyperdrive.local.example.com/db')).toBe(false);
    expect(isHyperdrive('not a url')).toBe(false);
  });
});

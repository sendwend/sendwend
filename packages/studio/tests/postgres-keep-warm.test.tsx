// @vitest-environment node
import type postgres from 'postgres';
import { defineConfig } from 'sendwend';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { postgresStats } from '../src/postgres';

/**
 * The keep-warm timer belongs to the pool, which outlives every evaluation of the stats module:
 * a reload that turns `keepWarm` off stops it, and one that turns it back on starts it again.
 */

const URL = 'postgres://keep-warm.test/db';
const counter = vi.hoisted(() => ({ pings: 0 }));

// The pool postgresStats opens itself: a stand-in for postgres.js that counts the warm-ups
vi.mock(import('postgres'), () => ({
  default: (() =>
    ((strings: unknown) => {
      if (Array.isArray(strings) && strings.join('').trim() === 'select 1') counter.pings += 1;
      return Promise.resolve([]);
    }) as unknown as postgres.Sql) as unknown as typeof postgres,
}));

beforeEach(() => {
  vi.useFakeTimers();
  counter.pings = 0;
});

afterEach(() => {
  postgresStats({
    connectionString: URL,
    config: defineConfig({ workflows: [] }),
    keepWarm: false,
  });
  vi.useRealTimers();
});

const open = (keepWarm?: boolean) =>
  postgresStats({
    connectionString: URL,
    config: defineConfig({ workflows: [] }),
    ...(keepWarm === undefined ? {} : { keepWarm }),
  });

test('a reload with keepWarm off stops the warming, and turning it on again restarts it', async () => {
  // The pools map exists once the module has been imported
  open(true);
  await vi.advanceTimersByTimeAsync(0);
  const first = counter.pings;
  expect(first).toBeGreaterThan(0);

  open(false);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(counter.pings).toBe(first);

  open(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(counter.pings).toBe(first * 2);
  await vi.advanceTimersByTimeAsync(4 * 60_000);
  expect(counter.pings).toBe(first * 3);
});

test('evaluating the module again with the same setting keeps one timer', async () => {
  open(true);
  open(true);
  await vi.advanceTimersByTimeAsync(0);
  const first = counter.pings;
  await vi.advanceTimersByTimeAsync(4 * 60_000);
  expect(counter.pings).toBe(first * 2);
});

test('a pool is not kept warm unless asked', async () => {
  open();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(counter.pings).toBe(0);
});

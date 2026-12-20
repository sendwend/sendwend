import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { ConditionCompileError } from '../src/condition/compile';
import type { ConditionIR } from '../src/ir';
import { visitorSubject } from '../src/store/index';
import { type PgliteDatabase, pgliteDatabase, truncateAll } from './pglite';

/**
 * `conditionHolds`: the one statement a journey, a trigger's gate and a date filter ask. The
 * condition semantics are pinned in condition-compile.test.ts; these tests pin what this
 * statement adds around them: a journey's event bounds, the trigger payload, a payload gate,
 * deployed segments and a visitor's devices.
 */

let database: PgliteDatabase;

beforeAll(async () => {
  database = await pgliteDatabase();
}, 30_000);

afterAll(async () => {
  await database.close();
});

beforeEach(async () => {
  await truncateAll(database.pg);
});

const purchased: ConditionIR = { type: 'performed', event: 'purchase' };

async function purchase(id: string, ts: number, payload: Record<string, unknown> = {}) {
  await database.store.insertEvent({ id, userId: 'u1', event: 'purchase', ts, payload });
}

describe('a journey bounds the events a performed counts', () => {
  test('from sinceMs and up to untilMs, both included', async () => {
    await purchase('p', 1_000);
    const holds = (bounds: { sinceMs?: number; untilMs?: number }) =>
      database.store.conditionHolds({ subject: 'u1', now: 5_000, condition: purchased, ...bounds });
    expect(await holds({})).toBe(true);
    expect(await holds({ sinceMs: 1_000 })).toBe(true);
    expect(await holds({ sinceMs: 1_001 })).toBe(false);
    expect(await holds({ untilMs: 1_000 })).toBe(true);
    expect(await holds({ untilMs: 999 })).toBe(false);
  });

  test('the event that started the journey is not its own conversion; another at that time is', async () => {
    await purchase('p', 1_000);
    const after = { event: 'purchase', ms: 1_000 };
    const question = { subject: 'u1', now: 5_000, sinceMs: 1_000, after };
    expect(await database.store.conditionHolds({ ...question, condition: purchased })).toBe(false);
    await purchase('q', 1_001);
    expect(await database.store.conditionHolds({ ...question, condition: purchased })).toBe(true);
    // `after` names one event: another event at the trigger's own time still counts
    await database.store.insertEvent({
      id: 'v',
      userId: 'u1',
      event: 'visit',
      ts: 1_000,
      payload: {},
    });
    expect(
      await database.store.conditionHolds({
        ...question,
        condition: { type: 'performed', event: 'visit' },
      })
    ).toBe(true);
  });
});

describe('what a trigger brings', () => {
  test('a trigger payload condition reads the journey’s payload, and needs one', async () => {
    const condition: ConditionIR = {
      type: 'trigger_payload',
      event: 'checkout',
      path: 'cart.total',
      op: 'gte',
      value: 100,
    };
    const ask = (triggerPayload?: unknown) =>
      database.store.conditionHolds({ subject: 'u1', now: 0, condition, triggerPayload });
    expect(await ask({ cart: { total: 120 } })).toBe(true);
    expect(await ask({ cart: { total: 80 } })).toBe(false);
    await expect(ask()).rejects.toBeInstanceOf(ConditionCompileError);
  });

  test('a payload gate and a profile filter are one question', async () => {
    await database.store.mergeProfile('u1', { plan: 'pro' });
    const where: ConditionIR = { type: 'payload', path: 'method', op: 'eq', value: 'google' };
    const filter: ConditionIR = { type: 'property', path: 'plan', op: 'eq', value: 'pro' };
    const gate = (payload: unknown, condition?: ConditionIR) =>
      database.store.conditionHolds({
        subject: 'u1',
        now: 0,
        condition,
        where: { where, payload },
      });
    expect(await gate({ method: 'google' })).toBe(true);
    expect(await gate({ method: 'email' })).toBe(false);
    expect(await gate({ method: 'google' }, filter)).toBe(true);
    expect(
      await gate({ method: 'google' }, { type: 'property', path: 'plan', op: 'eq', value: 'free' })
    ).toBe(false);
  });
});

describe('segments and subjects', () => {
  test('a segment is read as deployed; an unknown one is refused', async () => {
    await database.pg.query(
      `INSERT INTO workflow.segment (id, condition, hash) VALUES ('buyers', $1, 'h')`,
      [JSON.stringify(purchased)]
    );
    const ask = (segment: string) =>
      database.store.conditionHolds({
        subject: 'u1',
        now: 5_000,
        condition: { type: 'segment', segment },
      });
    expect(await ask('buyers')).toBe(false);
    await purchase('p', 1_000);
    expect(await ask('buyers')).toBe(true);
    await expect(ask('nobody')).rejects.toBeInstanceOf(ConditionCompileError);
  });

  test("a visitor's push devices are the ones registered before anyone signed in on them", async () => {
    const visitor = visitorSubject('v1');
    const reachable: ConditionIR = { type: 'reachable', channel: 'push' };
    const ask = (subject: string) =>
      database.store.conditionHolds({ subject, now: 0, condition: reachable });
    expect(await ask(visitor)).toBe(false);
    await database.store.upsertDevice({
      userId: null,
      visitorId: 'v1',
      token: 't',
      platform: 'ios',
      at: 1,
    });
    expect(await ask(visitor)).toBe(true);
    // Signed in: the device is the user's now, not the visitor's
    await database.store.upsertDevice({
      userId: 'u1',
      visitorId: 'v1',
      token: 't',
      platform: 'ios',
      at: 2,
    });
    expect(await ask(visitor)).toBe(false);
    expect(await ask('u1')).toBe(true);
  });
});

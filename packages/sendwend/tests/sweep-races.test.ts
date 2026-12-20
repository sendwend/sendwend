// The segment sweep's bulk writes against live ingest, a segment named after an Object.prototype
// key, and a page cut at its deadline while its bulk write fails (from the review of 6b7889e).
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { deployBundle, identifyUser, sweepSegments, sweepSegmentsPaged } from '../src/host/ingest';
import { and, compileBundle, gt, not, performed, segment, trigger, workflow } from '../src/index';
import { makeEnv } from './fake-cloudflare';
import { e, firstTimeRecovery, u } from './fixtures';
import { pgliteDatabase, truncateAll } from './pglite';

let db: Awaited<ReturnType<typeof pgliteDatabase>>;
beforeAll(async () => {
  db = await pgliteDatabase();
}, 30000);
beforeEach(async () => {
  await truncateAll(db.pg);
});
afterAll(async () => {
  await db.close();
});
async function deploy(id = 'high_score') {
  const { env } = makeEnv();
  const store = db.store;
  const seg = segment({ id, condition: and(gt(u.docs_count, 50), not(performed(e.login))) });
  const flow = workflow({
    id: 'welcome',
    reentry: { mode: 'never' },
    trigger: trigger.enters(seg),
  }).email(firstTimeRecovery);
  await deployBundle(env, compileBundle({ segments: [seg], workflows: [flow] }), store);
  return { env, store };
}

// Numeric strings force JS evaluation. The first identify enters u1 during seeding.
// The second removes u1 while u2 is being evaluated, before the batch is written.
test('A-B-A before the deferred verdict is applied', async () => {
  const { env, store } = await deploy();
  await store.mergeProfile('u1', { docs_count: '10' });
  await store.mergeProfile('u2', { docs_count: '80' });
  const racing = new Proxy(store, {
    get(target, key) {
      if (key === 'listSegmentCandidates')
        return async (page: Parameters<typeof store.listSegmentCandidates>[0]) => {
          const list = await store.listSegmentCandidates(page);
          await identifyUser(env, 'u1', { docs_count: '90' }, store);
          return list;
        };
      if (key === 'countEvents')
        return async (...args: Parameters<typeof store.countEvents>) => {
          if (args[0] === 'u2') await identifyUser(env, 'u1', { docs_count: '10' }, store);
          return store.countEvents(...args);
        };
      return Reflect.get(target, key);
    },
  });
  await sweepSegments(env, racing);
  const member = await store.isSegmentMember('high_score', 'u1');
  const next = await identifyUser(env, 'u1', { docs_count: '90' }, store);
  expect([member, next.started.length]).toEqual([false, 1]);
});

test('valid segment named constructor', async () => {
  const { env, store } = await deploy('constructor');
  await store.mergeProfile('u1', { docs_count: '90' });
  await sweepSegments(env, store);
  const member = await store.isSegmentMember('constructor', 'u1');
  const result = await sweepSegments(env, store);
  expect([member, result.started.length]).toEqual([true, 0]);
});

test('bulk failure and elapsed deadline', async () => {
  const { env, store } = await deploy();
  await db.pg.query(
    `INSERT INTO workflow.profile (user_id,props) SELECT 'u'||i::text,'{"docs_count":90}'::jsonb FROM generate_series(1,500) i`
  );
  let n = 0;
  const now = Date.now();
  const deadline = now + 30000;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const racing = new Proxy(store, {
    get(target, key) {
      if (key === 'applySegmentVerdicts')
        return async () => {
          clock.mockReturnValue(deadline + 1);
          throw new Error('timeout');
        };
      if (key === 'addSegmentMember')
        return async (...args: Parameters<typeof store.addSegmentMember>) => {
          n++;
          return store.addSegmentMember(...args);
        };
      return Reflect.get(target, key);
    },
  });
  const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await sweepSegmentsPaged(env, racing, { deadline });
    expect(n).toBeLessThan(500);
    expect(result.more).toBe(true);
    const resumed = await sweepSegmentsPaged(env, store, { after: result.lastUserId });
    expect(result.evaluated + resumed.evaluated).toBe(500);
  } finally {
    clock.mockRestore();
    warn.mockRestore();
  }
}, 30000);

import { webcrypto } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { ApnsProviderToken, ApnsPushSender } from '../src/apns';
import { defineConfig } from '../src/config';
import { compileBundle, event, performed, segment, trigger, workflow } from '../src/dsl';
import { matchesWhere } from '../src/engine/condition';
import { runJourney } from '../src/engine/interpreter';
import { authorized, bearerMatches } from '../src/host/auth';
import { handleRequest, serve } from '../src/host/http';
import { deployBundle, forgetUser, linkVisitor } from '../src/host/ingest';
import { UserErasedError, visitorSubject } from '../src/store/index';
import { TABLES, renderPostgresDdl } from '../src/store/tables';
import { createSimulator } from '../src/testing';
import { VapidSigner, WebPushSender, generateVapidKeys } from '../src/webpush';
import { FakeJourney } from './fake-cloudflare';
import { type PgliteDatabase, pgliteDatabase, truncateAll } from './pglite';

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

describe('B1: security fixes', () => {
  test('B1a: empty or whitespace API_TOKEN never authorizes and triggers 503 in production', async () => {
    const req = new Request('https://wf.test/ingest', {
      method: 'POST',
      headers: { authorization: 'Bearer ' },
      body: '{}',
    });
    expect(bearerMatches(req, '')).toBe(false);
    expect(bearerMatches(req, '   ')).toBe(false);
    expect(authorized(req, { API_TOKEN: '' })).toBe(false);
    expect(authorized(req, { API_TOKEN: '   ' })).toBe(false);
    expect(
      authorized(
        new Request('https://wf.test/ingest', { headers: { authorization: 'Bearer secret' } }),
        { API_TOKEN: 'secret' }
      )
    ).toBe(true);
    // Different-length tokens safely return false
    expect(
      bearerMatches(
        new Request('https://wf.test/ingest', { headers: { authorization: 'Bearer short' } }),
        'much-longer-secret-token'
      )
    ).toBe(false);

    // Production with API_TOKEN: '' refuses with 503 instead of running open
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'production', API_TOKEN: '' };
    const res = await handleRequest(
      new Request('https://wf.test/ingest', { method: 'POST', body: '{}' }),
      env,
      database.store
    );
    expect(res.status).toBe(503);
  });

  test('B1b: WebPushSender sets redirect: manual and refuses 3xx redirects', async () => {
    const vapid = await generateVapidKeys();
    const pair = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ]);
    const raw = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString(
      'base64url'
    );
    const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    const token = JSON.stringify({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: raw, auth },
    });

    let seenRedirect: string | undefined;
    const sender = new WebPushSender({
      credentials: new VapidSigner({
        subject: 'mailto:ops@acme.test',
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      }),
      render: async () => ({ title: 'Hi', body: 'Test' }),
      fetch: async (_url, init) => {
        seenRedirect = init?.redirect;
        return new Response(null, { status: 302, headers: { location: 'https://evil.test' } });
      },
    });

    await expect(
      sender.send({
        workflow: 'w',
        instanceId: 'i1',
        nodeId: 'n1',
        channel: 'push',
        template: 't',
        props: {},
        userId: 'u1',
        recipient: token,
        device: { token, platform: 'web' },
        idempotencyKey: 'i1:n1',
      })
    ).rejects.toThrow(/unexpected answer from the push service: 302/);
    expect(seenRedirect).toBe('manual');
  });

  test('B1c: custom config.runtime modes do not run open without API_TOKEN', async () => {
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'staging' };
    const res = await serve(new Request('https://wf.test/bundle'), {
      env,
      store: database.store,
      host: {
        bundle: () => compileBundle({ workflows: [] }),
        config: defineConfig({ workflows: [], runtime: { staging: { timeScale: 1 } } }),
      },
    });
    expect(res.status).toBe(503);
  });

  test('B1d: ApnsPushSender encodes recipient device token in URL path', async () => {
    const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.toString('base64')}\n-----END PRIVATE KEY-----\n`;

    let requestedUrl = '';
    const sender = new ApnsPushSender({
      credentials: new ApnsProviderToken({
        keyId: 'KEY1234567',
        teamId: 'TEAM123456',
        privateKey: pem,
      }),
      topic: 'io.acme.app',
      environment: 'sandbox',
      render: async () => ({ title: 'Hi', body: 'Body' }),
      fetch: async (url) => {
        requestedUrl = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
        return new Response(null, { status: 200 });
      },
    });

    await sender.send({
      workflow: 'w',
      instanceId: 'i1',
      nodeId: 'n1',
      channel: 'push',
      template: 't',
      props: {},
      userId: 'u1',
      recipient: '../evil?foo=1#bar',
      device: { token: '../evil?foo=1#bar', platform: 'ios' },
      idempotencyKey: 'i1:n1',
    });
    expect(requestedUrl).toBe(
      `https://api.sandbox.push.apple.com/3/device/${encodeURIComponent('../evil?foo=1#bar')}`
    );
  });
});

describe('B2: concurrency, locking & GDPR erasure fixes', () => {
  test('B2c: updateSuppressions refuses an erased user inside the transaction', async () => {
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' };
    await database.store.mergeProfile('u1', { email: 'u1@acme.test' });
    await forgetUser(env, 'u1', database.store);

    await expect(
      database.store.updateSuppressions('u1', 'email', [{ topic: null, suppressed: true }], 10)
    ).rejects.toBeInstanceOf(UserErasedError);
    expect(await database.store.isSuppressed('u1', 'email')).toBe(false);
  });

  test('B2d: POST /users/forget returns 400 when both userId and visitorId are provided', async () => {
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' };
    const res = await handleRequest(
      new Request('https://wf.test/users/forget', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userId: 'u1', visitorId: 'v1' }),
      }),
      env,
      database.store
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'pass either userId or visitorId, not both' });
  });

  test('B2d: unlinked visitor erasure deletes visitor row, blocks touchVisitor and linkVisitor', async () => {
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' };
    await database.store.touchVisitor('v1', 100);
    await forgetUser(env, visitorSubject('v1'), database.store);

    const remaining = await database.pg.query(
      `SELECT visitor_id FROM workflow.visitor WHERE visitor_id = 'v1'`
    );
    expect(remaining.rows).toHaveLength(0);

    // touchVisitor must not re-insert the erased visitor row
    expect(await database.store.touchVisitor('v1', 200)).toBe('visitor:v1');
    const afterTouch = await database.pg.query(
      `SELECT visitor_id FROM workflow.visitor WHERE visitor_id = 'v1'`
    );
    expect(afterTouch.rows).toHaveLength(0);

    // linkVisitor refuses linking an erased visitor to a signed-in user
    await expect(database.store.linkVisitor('v1', 'u1', 300)).rejects.toBeInstanceOf(
      UserErasedError
    );
  });

  test('B2d: linkVisitor marks dropped visitor instance exited, clears run rows, and keeps execution for stopInstance', async () => {
    const journey = new FakeJourney();
    const env = { JOURNEY: journey, ENVIRONMENT: 'development' };
    const subject = visitorSubject('v1');
    await database.store.touchVisitor('v1', 1);

    // Both visitor and signed-in user have a running entry for workflow 'w'
    await database.store.enterJourney({
      workflow: 'w',
      userId: 'u1',
      instanceId: 'inst-user',
      occurrence: 'occ-u',
      reentry: { mode: 'never' },
      hash: 'h1',
      ts: 10,
    });
    await database.store.enterJourney({
      workflow: 'w',
      userId: subject,
      instanceId: 'inst-visitor',
      occurrence: 'occ-v',
      reentry: { mode: 'never' },
      hash: 'h1',
      ts: 20,
      execution: { name: 'exec-v', target: 'arn:fn:1', input: '{}' },
    });
    await database.store.reporting.instanceStarted({
      workflow: 'w',
      instanceId: 'inst-visitor',
      userId: subject,
      at: 20,
    });
    await database.pg.query(
      `INSERT INTO workflow.run (instance_id, params, entered_at, status, signals, lease_gen, created_at)
       VALUES ('inst-visitor', '{}', now(), 'waiting', 0, 0, now())`
    );

    await linkVisitor(env, 'v1', 'u1', database.store, 500);

    // Instance row was marked exited (not left running under u1)
    const inst = await database.pg.query<{ status: string; finished_at: unknown }>(
      `SELECT status, finished_at FROM workflow.instance WHERE instance_id = 'inst-visitor'`
    );
    expect(inst.rows[0]?.status).toBe('exited');
    expect(inst.rows[0]?.finished_at).not.toBeNull();

    // Node run row was cleared
    const runs = await database.pg.query(
      `SELECT instance_id FROM workflow.run WHERE instance_id = 'inst-visitor'`
    );
    expect(runs.rows).toHaveLength(0);

    // Execution row stayed intact (moved to u1) so AWS stopInstance can look up its ARN
    const exec = await database.pg.query<{ user_id: string }>(
      `SELECT user_id FROM workflow.execution WHERE instance_id = 'inst-visitor'`
    );
    expect(exec.rows[0]?.user_id).toBe('u1');
  });

  test('B2b: removeSegmentMember cleans membership and pending starts cleanly', async () => {
    await database.store.addSegmentMember('vip', 'u1', 100, ['w1']);
    expect(await database.store.isSegmentMember('vip', 'u1')).toBe(true);
    expect(await database.store.pendingSegmentStarts('vip', 'u1')).toEqual([
      { workflow: 'w1', since: 100 },
    ]);

    await database.store.removeSegmentMember('vip', 'u1');
    expect(await database.store.isSegmentMember('vip', 'u1')).toBe(false);
    expect(await database.store.pendingSegmentStarts('vip', 'u1')).toEqual([]);
  });

  test('B2a: reporting lockMessage and recordUnsubscribe retry once when owner changes mid-transaction', async () => {
    const subject = visitorSubject('v1');
    await database.store.touchVisitor('v1', 1);
    const id = await database.store.reporting.recordMessage({
      workflow: 'w',
      instanceId: 'i1',
      nodeId: 'n1',
      template: 'welcome',
      channel: 'email',
      userId: subject,
      topic: 'marketing',
      idempotencyKey: 'i1:n1',
      sentAt: 100,
    });

    // Simulate a concurrent linkVisitor moving the message right between the unlocked owner read
    // and the locked re-read inside lockMessage / recordUnsubscribe. Because PGlite is single-
    // connection, we mutate inside tx to trigger rollback, then persist the move after rollback so
    // the retry transaction sees the committed new owner.
    const makeRacingStore = async (nextOwner: string) => {
      let txCount = 0;
      let raced = false;
      const baseClient = database.client;
      const { PostgresJourneyStore } = await import('../src/store/postgres');
      const racingStore = new PostgresJourneyStore({
        query: (text, params) => baseClient.query(text, params),
        transaction: async <T>(fn: (tx: typeof baseClient) => Promise<T>): Promise<T> => {
          txCount++;
          let triggeredRace = false;
          try {
            return await baseClient.transaction((tx) =>
              fn({
                transaction: (inner) => tx.transaction(inner),
                query: async <R>(text: string, params?: readonly unknown[]): Promise<R[]> => {
                  const res = await tx.query<R>(text, params);
                  if (!raced && text.includes('pg_advisory_xact_lock')) {
                    raced = true;
                    triggeredRace = true;
                    await tx.query(`UPDATE workflow.message SET user_id = $1 WHERE id = $2`, [
                      nextOwner,
                      id,
                    ]);
                  }
                  return res;
                },
              })
            );
          } catch (error) {
            if (triggeredRace) {
              await baseClient.query(`UPDATE workflow.message SET user_id = $1 WHERE id = $2`, [
                nextOwner,
                id,
              ]);
            }
            throw error;
          }
        },
      });
      return { racingStore, getTxCount: () => txCount };
    };

    const openRace = await makeRacingStore('u1');
    const opened = await openRace.racingStore.reporting.recordOpen(id, (msg) => {
      expect(msg.userId).toBe('u1');
      return {
        at: 300,
        machine: false,
        reason: null,
        userAgent: null,
        asn: null,
        organization: null,
        country: null,
      };
    });
    expect(opened).toBe(true);
    expect(openRace.getTxCount()).toBe(2);

    const unsubRace = await makeRacingStore('u2');
    const unsub = await unsubRace.racingStore.reporting.recordUnsubscribe(id, 400, 'topic');
    expect(unsub).toEqual({ userId: 'u2', topic: 'marketing' });
    expect(unsubRace.getTxCount()).toBe(2);
    expect(await database.store.isSuppressed('u2', 'email', 'marketing')).toBe(true);
  });
});

describe('B3: engine, SQL & schema index fixes', () => {
  test('B3a: reentry after_exit without cooldown allows re-entry even when prior entry has future-skewed ts', async () => {
    const first = await database.store.enterJourney({
      workflow: 'w',
      userId: 'u1',
      instanceId: 'i1',
      occurrence: 'occ-1',
      reentry: { mode: 'after_exit' },
      hash: 'h1',
      ts: 10_000, // skewed in the future relative to occ-2
    });
    expect(first).toBe('entered');
    await database.store.setEntryStatus('i1', 'completed');

    const second = await database.store.enterJourney({
      workflow: 'w',
      userId: 'u1',
      instanceId: 'i2',
      occurrence: 'occ-2',
      reentry: { mode: 'after_exit' },
      hash: 'h1',
      ts: 5_000,
    });
    expect(second).toBe('entered');
  });

  test('B3b: listSegmentCandidates & listDateCandidates include device-only users; swapRoutes cleans orphaned segment_start', async () => {
    await database.store.upsertDevice({
      userId: 'device-only-user',
      token: 'tok-1',
      platform: 'ios',
      at: 100,
    });

    const segCandidates = await database.store.listSegmentCandidates({
      segments: [{ id: 'has_push', condition: { type: 'reachable', channel: 'push' } }],
      now: 200,
      limit: 10,
    });
    expect(segCandidates).toEqual([
      {
        userId: 'device-only-user',
        segments: ['has_push'],
        verdicts: { has_push: true },
        members: {},
        stamp: expect.any(String),
      },
    ]);

    const dateCandidates = await database.store.listDateCandidates({
      filter: { type: 'reachable', channel: 'push' },
      now: 200,
      limit: 10,
    });
    expect(dateCandidates).toEqual([{ userId: 'device-only-user', certain: true }]);

    // Orphaned segment_start rows are cleaned on swapRoutes when segment trigger is removed
    const e = event<{ x: Record<string, never> }>();
    const s = segment({ id: 'seg1', condition: performed(e.x) });
    const w = workflow({ id: 'w_seg', reentry: { mode: 'never' }, trigger: trigger.enters(s) });
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' };
    await deployBundle(env, compileBundle({ workflows: [w], segments: [s] }), database.store);
    await database.store.addSegmentMember('seg1', 'u1', 100, ['w_seg']);
    expect(await database.store.pendingSegmentStarts('seg1', 'u1')).toHaveLength(1);

    // Redeploy without w_seg -> orphaned segment_start removed
    await deployBundle(env, compileBundle({ workflows: [], segments: [s] }), database.store);
    expect(await database.store.pendingSegmentStarts('seg1', 'u1')).toEqual([]);
  });

  test('B3d: TABLES and renderPostgresDdl include the 3 new additive indexes', () => {
    expect(TABLES.erasure.indexes).toContainEqual(['erasedAt']);
    expect(TABLES.entry.indexes).toContainEqual(['status', 'admittedAt']);
    expect(TABLES.execution.indexes).toContainEqual(['checkedAt']);
    const ddl = renderPostgresDdl();
    expect(ddl).toContain('erasure_erased_at_index');
    expect(ddl).toContain('entry_status_admitted_at_index');
    expect(ddl).toContain('execution_checked_at_index');
  });

  test('B3e: awaitTail respects goal.exitOnMatch === false (ends completed with convertedAt)', async () => {
    const e = event<{ start: Record<string, never>; buy: Record<string, never> }>();
    const flow = workflow({
      id: 'tail_goal',
      reentry: { mode: 'never' },
      trigger: trigger.event(e.start),
      goal: { condition: performed(e.buy), within: '7 days', exitOnMatch: false },
    }).delay('1 day');

    const sim = createSimulator(defineConfig({ workflows: [flow] }));
    const startAt = Date.UTC(2026, 5, 1, 0, 0, 0);
    const res = await sim.run('tail_goal', {
      startAt,
      trigger: { event: e.start, payload: {} },
      timeline: [{ kind: 'event', event: e.buy, payload: {}, after: '3 days' }],
    });
    expect(res.outcome).toEqual({
      status: 'completed',
      convertedAt: startAt + 3 * 86_400_000,
    });
  });

  test('B3f: waitUntil ignores the triggering event itself even with same or future-skewed timestamp', async () => {
    const e = event<{ ping: Record<string, never> }>();
    const flow = workflow({
      id: 'wait_same',
      reentry: { mode: 'never' },
      trigger: trigger.event(e.ping),
    }).waitUntil(performed(e.ping), {
      timeout: '1 hour',
      onTimeout: (b) => b.exit('timed_out'),
    });

    const sim = createSimulator(defineConfig({ workflows: [flow] }));
    const startAt = Date.UTC(2026, 5, 1, 12, 0, 0);
    // Trigger timestamp is skewed 5 seconds ahead of startAt, and no second ping arrives
    const res = await sim.run('wait_same', {
      startAt,
      trigger: { event: e.ping, payload: {}, ts: startAt + 5_000 },
    });
    expect(res.outcome).toEqual({ status: 'exited', reason: 'timed_out' });

    // A genuinely later ping after trigger.ts satisfies waitUntil
    const res2 = await sim.run('wait_same', {
      startAt,
      trigger: { event: e.ping, payload: {}, ts: startAt + 5_000 },
      timeline: [{ kind: 'event', event: e.ping, payload: {}, after: '10 minutes' }],
    });
    expect(res2.outcome).toEqual({ status: 'completed' });
  });

  test('B3g: valueAtPath blocks prototype traversal and pendingSegmentStarts returns number', async () => {
    expect(matchesWhere({}, { type: 'payload', path: 'toString', op: 'exists' })).toBe(false);
    expect(matchesWhere({}, { type: 'payload', path: 'constructor', op: 'exists' })).toBe(false);
    expect(matchesWhere({}, { type: 'payload', path: '__proto__', op: 'exists' })).toBe(false);
    expect(matchesWhere({ a: 1 }, { type: 'payload', path: 'a', op: 'eq', value: 1 })).toBe(true);

    await database.store.addSegmentMember('seg', 'u1', 1_700_000_000_000, ['wf']);
    const pending = await database.store.pendingSegmentStarts('seg', 'u1');
    expect(typeof pending[0]?.since).toBe('number');
    expect(pending[0]?.since).toBe(1_700_000_000_000);
  });

  // Also ensure runJourney directly honors B3e without simulator wrapper
  test('B3e direct runJourney verification', async () => {
    const e = event<{ s: Record<string, never>; b: Record<string, never> }>();
    const ir = workflow({
      id: 'direct',
      reentry: { mode: 'never' },
      trigger: trigger.event(e.s),
      goal: { condition: performed(e.b), within: '1 hour', exitOnMatch: false },
    }).toIR();
    let buyHappened = false;
    const now = Date.now();
    const outcome = await runJourney(ir, {
      userId: 'u1',
      instanceId: 'i1',
      enteredAtMs: now - 1_000,
      step: {
        do: async (_n, fn) => fn(),
        sleep: async () => {},
        subscribe: async () => {},
        unsubscribe: async () => {},
        waitForWake: async () => {
          buyHappened = true;
          return 'event';
        },
      },
      facts: {
        countEvents: async (ev) => (ev === 'b' && buyHappened ? 1 : 0),
        getProperty: async () => undefined,
        getSegmentCondition: async () => undefined,
        listDevices: async () => [],
      },
      messages: { send: async () => {} },
      events: { emit: async () => {} },
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.convertedAt).toBeTypeOf('number');
  });
});

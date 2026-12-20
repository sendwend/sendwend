import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { AwsEngineStep } from '../src/aws/engine-step';
import { AwsInstances } from '../src/aws/instances';
import { JourneyRunner } from '../src/cloudflare/runner';
import { event, performed, trigger, workflow } from '../src/dsl';
import { PermanentError, isUnanswered } from '../src/engine/retry';
import { RunStore } from '../src/node/runs';
import { NodeRuntime } from '../src/node/runtime';
import { UserErasedError } from '../src/store/erasure';
import { emailTransport as cloudflareEmailTransport } from '../src/transports/cloudflare-email';
import { emailTransport as sesEmailTransport } from '../src/transports/ses';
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

describe('B4a: Cloudflare adapter fixes', () => {
  test('cloudflareEmailTransport({ binding }) wraps RPC throws in UnansweredSendError', async () => {
    const transport = cloudflareEmailTransport({
      binding: {
        send: async () => {
          throw new Error('RPC timeout');
        },
      },
    });
    const error = await transport
      .send({
        from: 'hi@acme.test',
        to: 'ada@acme.test',
        subject: 'Hi',
        html: '<p>Hi</p>',
        idempotencyKey: 'i1:n1',
      })
      .catch((e: unknown) => e);
    expect(isUnanswered(error)).toBe(true);
    expect((error as Error).message).toContain('RPC timeout');
  });

  test('CfEngineStep.subscribe converts non-retryable errors into NonRetryableError', async () => {
    const e = event<{ done: Record<string, never> }>();
    const flow = workflow({
      id: 'w_wait',
      reentry: { mode: 'never' },
      trigger: trigger.event(e.done),
    }).waitUntil(performed(e.done), { timeout: '1 hour' });
    const ir = flow.toIR();
    await database.store.putWorkflowIR(ir);
    await database.store.enterJourney({
      workflow: 'w_wait',
      subject: 'u1',
      instanceId: 'inst-1',
      occurrence: 'occ-1',
      reentry: { mode: 'never' },
      hash: ir.contentHash,
      ts: 100,
    });
    // Erase u1 mid-flight right as subscribe runs (after admission has already passed)
    let erasedOnSubscribe = false;
    const storeProxy = new Proxy(database.store, {
      get(target, prop, receiver) {
        if (prop === 'subscribe') {
          return async (...args: Parameters<typeof target.subscribe>) => {
            if (!erasedOnSubscribe) {
              erasedOnSubscribe = true;
              await target.requestErasure('u1', 150);
            }
            return target.subscribe(...args);
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    class TestRunner extends JourneyRunner {
      protected override createStore() {
        return storeProxy;
      }
    }
    const runner = new TestRunner({}, { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' });

    const stepErrors = new Map<string, unknown>();
    const step = {
      do: async (name: string, fn: () => Promise<unknown>) => {
        try {
          return await fn();
        } catch (err) {
          stepErrors.set(name, err);
          throw err;
        }
      },
      sleep: async () => {},
      waitForEvent: async () => ({ payload: {} }),
    };

    const caught = await runner
      .run(
        {
          instanceId: 'inst-1',
          timestamp: new Date(100),
          payload: {
            workflowId: 'w_wait',
            contentHash: ir.contentHash,
            subject: 'u1',
            trigger: { event: 'done', payload: {}, ts: 100 },
          },
        },
        step as never
      )
      .catch((err: unknown) => err);

    const subscribeError = [...stepErrors.entries()].find(([name]) =>
      name.includes('subscribe')
    )?.[1];
    expect(subscribeError).toBeInstanceOf(Error);
    expect((subscribeError as Error).name).toBe('NonRetryableError');
    expect((subscribeError as { cause?: unknown }).cause).toBeInstanceOf(UserErasedError);
    expect(caught).toBe(subscribeError);
  });
});

describe('B4b: AWS adapter fixes', () => {
  test('AwsEngineStep.subscribe attaches catch handler to callback promise to avoid UnhandledPromiseRejection', async () => {
    let rejectCallback!: (err: Error) => void;
    const callbackPromise = new Promise<string>((_res, rej) => {
      rejectCallback = rej;
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const context = {
        step: async (_name: string, fn: () => Promise<unknown>) => fn(),
        wait: async () => {},
        createCallback: async () => [callbackPromise, 'cb-1'] as const,
      };
      const executions = {
        armCallback: async () => {},
        clearCallback: async () => {},
      };
      const lambda = { completeCallback: async () => true };
      const step = new AwsEngineStep(
        context as never,
        database.store,
        executions as never,
        lambda as never,
        'u1',
        'inst-aws-1'
      );

      await step.subscribe('w1:subscribe:0', ['login'], { deadlineMs: Date.now() + 5_000 });
      // Callback rejects before waitForWake awaits it
      rejectCallback(new Error('callback expired early'));
      await new Promise<void>((r) => {
        setTimeout(r, 20);
      });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('AwsInstances.reconcile unsubscribes and clears callback when execution ends on platform', async () => {
    const store = database.store;
    const executions = store.executions;
    await store.enterJourney({
      workflow: 'w1',
      subject: 'u1',
      instanceId: 'inst-reconcile',
      occurrence: 'occ-1',
      reentry: { mode: 'never' },
      hash: 'h1',
      ts: 100,
      execution: { name: 'exec-1', target: 'arn:fn:1', input: '{}' },
    });
    await executions.markSubmitted('inst-reconcile', 'arn:exec:1', 110);
    await store.subscribe('inst-reconcile', 'u1', ['login'], 120);
    await executions.armCallback('inst-reconcile', { id: 'cb-1', generation: 1, deadlineAt: 9999 });

    const instances = new AwsInstances({
      store,
      executions,
      lambda: {
        startExecution: async () => ({}),
        completeCallback: async () => true,
        stopExecution: async () => true,
        executionState: async () => 'timed_out',
        findExecution: async () => 'arn:exec:1',
      },
      target: async () => 'arn:fn:1',
      now: () => 10_000_000,
    });

    await instances.maintain();

    const subs = await database.pg.query(
      `SELECT wake_handle FROM workflow.subscription WHERE subject_id = $1 AND event = $2`,
      ['u1', 'login']
    );
    expect(subs.rows).toEqual([]);
    const record = await executions.get('inst-reconcile');
    expect(record?.callbackId).toBeUndefined();
    const entry = await store.getEntry('w1', 'u1', 'occ-1');
    expect(entry?.status).toBe('failed');
  });
});

describe('B4c: Node runtime & RunStore fixes', () => {
  test('TurnStep timeout suppresses late rejection from slow step without UnhandledPromiseRejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const runs = new RunStore(database.client);
      const now = 1_000;
      const runtime = new NodeRuntime({
        runs,
        now: () => now,
        retry: { limit: 0, delayMs: 10, timeoutMs: 30 },
        open: () => ({
          store: database.store,
          close: async () => {},
          execute: async (step) => {
            await step.do(
              'slow-step',
              () =>
                new Promise<void>((_res, rej) => {
                  setTimeout(() => rej(new Error('late boom')), 60);
                })
            );
            return { status: 'completed' };
          },
        }),
      });
      await runs.create(
        'inst-timeout',
        { workflowId: 'w', contentHash: 'h', subject: 'u1', trigger: { event: 'go', payload: {} } },
        now,
        now
      );
      const turn = await runtime.turn();
      expect(turn).toMatchObject({ instanceId: 'inst-timeout', ended: 'errored' });
      // Wait past the 60ms late rejection
      await new Promise<void>((r) => {
        setTimeout(r, 90);
      });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('RunStore.signal wakes waiting runs but does not cut short sleeping runs', async () => {
    const runs = new RunStore(database.client);
    const t0 = 10_000;
    const futureWake = t0 + 60_000;

    await runs.create(
      'run-sleep',
      { workflowId: 'w', contentHash: 'h', subject: 'u1', trigger: { event: 'go', payload: {} } },
      t0,
      t0
    );
    await runs.create(
      'run-wait',
      { workflowId: 'w', contentHash: 'h', subject: 'u2', trigger: { event: 'go', payload: {} } },
      t0,
      t0
    );

    // Park run-sleep as sleeping (e.g. delay or budget:sleep) and run-wait as waiting
    const c1 = await runs.claim('w1', t0, 5_000);
    const c2 = await runs.claim('w1', t0, 5_000);
    if (c1 === undefined || c2 === undefined) throw new Error('expected two claimed runs');
    const sleepRun = c1.instanceId === 'run-sleep' ? c1 : c2;
    const waitRun = c1.instanceId === 'run-wait' ? c1 : c2;

    await runs.suspend(sleepRun, { status: 'sleeping', wakeAt: futureWake }, t0);
    await runs.suspend(waitRun, { status: 'waiting', wakeAt: futureWake, ifSignals: 0 }, t0);

    const tSignal = t0 + 1_000;
    await runs.signal('run-sleep', tSignal);
    await runs.signal('run-wait', tSignal);

    const rows = await database.pg.query<{ instance_id: string; wake_ms: number; signals: number }>(
      `SELECT instance_id, (extract(epoch FROM wake_at) * 1000)::double precision AS wake_ms, signals
       FROM workflow.run ORDER BY instance_id`
    );
    const byId = new Map(rows.rows.map((r) => [r.instance_id, r]));
    // Sleeping run keeps future wake_at (not prematurely woken)
    expect(byId.get('run-sleep')?.wake_ms).toBe(futureWake);
    expect(byId.get('run-sleep')?.signals).toBe(1);
    // Waiting run is pulled forward to tSignal
    expect(byId.get('run-wait')?.wake_ms).toBe(tSignal);
    expect(byId.get('run-wait')?.signals).toBe(1);
  });
});

describe('B4d: WebPush invalid P-256 curve key', () => {
  test('settles undelivered as InvalidSubscription instead of throwing retryable DOMException', async () => {
    const vapid = await generateVapidKeys();
    // 65 bytes starting with 0x04, but all zeros for (x, y) — NOT a point on the P-256 curve
    const offCurve = new Uint8Array(65);
    offCurve[0] = 4;
    const p256dh = Buffer.from(offCurve).toString('base64url');
    const auth = Buffer.from(new Uint8Array(16).fill(1)).toString('base64url');
    const token = JSON.stringify({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh, auth },
    });

    const sender = new WebPushSender({
      credentials: new VapidSigner({
        subject: 'mailto:ops@acme.test',
        publicKey: vapid.publicKey,
        privateKey: vapid.privateKey,
      }),
      render: async () => ({ title: 'Hi', body: 'Body' }),
      fetch: vi.fn<typeof fetch>(),
    });

    const result = await sender.send({
      workflow: 'w',
      instanceId: 'i1',
      nodeId: 'n1',
      channel: 'push',
      template: 't',
      props: {},
      subject: 'u1',
      recipient: token,
      device: { token, platform: 'web' },
      idempotencyKey: 'i1:n1',
    });

    expect(result).toEqual({ delivered: false, reason: 'InvalidSubscription' });
  });
});

describe('B4e: SES missing credentials & empty session token', () => {
  test('throws PermanentError (not_configured) when AWS credentials are missing or blank', async () => {
    const savedKey = process.env.AWS_ACCESS_KEY_ID;
    const savedSecret = process.env.AWS_SECRET_ACCESS_KEY;
    const savedToken = process.env.AWS_SESSION_TOKEN;
    try {
      process.env.AWS_ACCESS_KEY_ID = '   ';
      process.env.AWS_SECRET_ACCESS_KEY = '';
      process.env.AWS_SESSION_TOKEN = '';
      const transport = sesEmailTransport({ region: 'us-east-1', fetch: vi.fn<typeof fetch>() });
      const err = await transport
        .send({
          from: 'hi@acme.test',
          to: 'ada@acme.test',
          subject: 'Hi',
          html: '<p>Hi</p>',
          idempotencyKey: 'i1:n1',
        })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PermanentError);
      expect((err as PermanentError).reason).toBe('not_configured');
    } finally {
      if (savedKey === undefined) delete process.env.AWS_ACCESS_KEY_ID;
      else process.env.AWS_ACCESS_KEY_ID = savedKey;
      if (savedSecret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
      else process.env.AWS_SECRET_ACCESS_KEY = savedSecret;
      if (savedToken === undefined) delete process.env.AWS_SESSION_TOKEN;
      else process.env.AWS_SESSION_TOKEN = savedToken;
    }
  });

  test('ignores empty AWS_SESSION_TOKEN="" instead of signing an empty x-amz-security-token header', async () => {
    const savedKey = process.env.AWS_ACCESS_KEY_ID;
    const savedSecret = process.env.AWS_SECRET_ACCESS_KEY;
    const savedToken = process.env.AWS_SESSION_TOKEN;
    try {
      process.env.AWS_ACCESS_KEY_ID = 'AKIAIOSFODNN7EXAMPLE';
      process.env.AWS_SECRET_ACCESS_KEY = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
      process.env.AWS_SESSION_TOKEN = '';
      let seenHeaders: Headers | undefined;
      const transport = sesEmailTransport({
        region: 'us-east-1',
        fetch: async (_url, init) => {
          seenHeaders = new Headers(init?.headers);
          return new Response(JSON.stringify({ MessageId: 'ses-1' }), { status: 200 });
        },
      });
      await transport.send({
        from: 'hi@acme.test',
        to: 'ada@acme.test',
        subject: 'Hi',
        html: '<p>Hi</p>',
        idempotencyKey: 'i1:n1',
      });
      expect(seenHeaders?.get('x-amz-security-token')).toBeNull();
    } finally {
      if (savedKey === undefined) delete process.env.AWS_ACCESS_KEY_ID;
      else process.env.AWS_ACCESS_KEY_ID = savedKey;
      if (savedSecret === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
      else process.env.AWS_SECRET_ACCESS_KEY = savedSecret;
      if (savedToken === undefined) delete process.env.AWS_SESSION_TOKEN;
      else process.env.AWS_SESSION_TOKEN = savedToken;
    }
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  JourneyClient,
  type JourneyQueueBinding,
  JourneyValidationError,
  cloudflareQueue,
} from '../src/client';
import { journeyWorker } from '../src/cloudflare/worker';
import { defineContract } from '../src/contract';
import { profileUpdatedEvent, relevantEvents } from '../src/engine/condition';
import { type QueueMessageLike, ingestBatch } from '../src/host/batch';
import { registerDevice, sweepSegments } from '../src/host/ingest';
import { defineConfig, event, trigger, workflow } from '../src/index';
import { PostgresJourneyStore, SubjectMergedError } from '../src/store/index';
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
  vi.restoreAllMocks();
});

const contract = defineContract({
  events: { login: z.looseObject({ method: z.string() }) },
  profile: z.strictObject({ email: z.optional(z.email()), name: z.string() }),
});

const e = event<{ login: { method: string } }>();
const flow = workflow({
  id: 'welcome',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.login),
}).sendEvent(e.login, {
  method: 'again',
});
const config = defineConfig({ contract, workflows: [flow], templates: {} } as never);

async function setup() {
  const journey = new FakeJourney();
  const env = { JOURNEY: journey, ENVIRONMENT: 'development' };
  const worker = journeyWorker<typeof env>({
    email: () => ({ send: async () => ({}) }),
    store: () => ({ store: database.store, close: async () => {} }),
    config,
  });
  const call = (body: unknown) =>
    worker.fetch(
      new Request('http://worker/ingest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env
    );
  await worker.fetch(new Request('http://worker/bundle/deploy', { method: 'POST' }), env);
  return { worker, env, journey, call };
}

function message(body: unknown, attempts = 1) {
  return {
    id: 'm1',
    body,
    attempts,
    ack: vi.fn<QueueMessageLike['ack']>(),
    retry: vi.fn<QueueMessageLike['retry']>(),
  };
}

const login = { event: 'login', payload: { method: 'email' }, id: 'evt-1', ts: 1_000 };

/** The profile of the user the app knows by `userId`. */
const profileOf = async (userId: string) => {
  const subject = await database.store.findSubject({ userId });
  return subject === undefined ? undefined : database.store.getProfile(subject);
};

describe('POST /ingest', () => {
  test('the profile is in place when the event starts the journey', async () => {
    const { call, journey } = await setup();
    const merge = vi.spyOn(database.store, 'mergeProfile');
    const insert = vi.spyOn(database.store, 'insertEvent');

    const response = await call({
      userId: 'u1',
      profile: { name: 'Ada', email: 'ada@example.com' },
      events: [login],
    });

    expect(response.status).toBe(200);
    expect(merge.mock.invocationCallOrder[0]).toBeLessThan(
      insert.mock.invocationCallOrder[0] ?? Number.NaN
    );
    expect(await profileOf('u1')).toEqual({
      name: 'Ada',
      email: 'ada@example.com',
    });
    expect(journey.created).toHaveLength(1);
  });

  test('one refused event refuses the whole batch, profile included', async () => {
    const { call, journey } = await setup();

    const response = await call({
      userId: 'u1',
      profile: { name: 'Ada' },
      events: [login, { event: 'login', payload: { method: 1 } }],
    });

    expect(response.status).toBe(400);
    expect(await profileOf('u1')).toBeUndefined();
    expect(journey.created).toHaveLength(0);
  });

  test.each([
    ['nothing to report', { userId: 'u1' }],
    ['no user', { events: [login] }],
    ['a nested profile value', { userId: 'u1', profile: { name: { first: 'A' } } }],
    ['a reserved event', { userId: 'u1', events: [{ event: '$x' }] }],
  ])('refuses %s', async (_, body) => {
    const { call } = await setup();
    expect((await call(body)).status).toBe(400);
  });
});

describe('the profile keeps the latest write of each property', () => {
  test('a redelivered older patch does not put an old address back', async () => {
    await database.store.mergeProfile('u1', { email: 'new@example.com', name: 'Ada' }, 2_000);
    const merged = await database.store.mergeProfile(
      'u1',
      { email: 'old@example.com', plan: 'pro' },
      1_000
    );
    expect(merged).toEqual({ email: 'new@example.com', name: 'Ada', plan: 'pro' });
  });

  test('a cleared property stays cleared against an older patch', async () => {
    await database.store.mergeProfile('u1', { email: 'a@example.com' }, 1_000);
    await database.store.mergeProfile('u1', { email: null }, 3_000);
    expect(await database.store.mergeProfile('u1', { email: 'a@example.com' }, 2_000)).toEqual({});
  });
});

describe('journeyWorker queue', () => {
  test('applies a batch and acknowledges it', async () => {
    const { worker, env, journey } = await setup();
    const delivered = message({ userId: 'u1', profile: { name: 'Ada' }, at: 1, events: [login] });

    await worker.queue({ messages: [delivered] }, env);

    expect(delivered.ack).toHaveBeenCalledTimes(1);
    expect(delivered.retry).not.toHaveBeenCalled();
    expect(await profileOf('u1')).toEqual({ name: 'Ada' });
    expect(journey.created).toHaveLength(1);
  });

  test('a redelivered batch records its event and starts its journey once', async () => {
    const { worker, env, journey } = await setup();
    const body = { userId: 'u1', events: [login] };

    await worker.queue({ messages: [message(body)] }, env);
    await worker.queue({ messages: [message(body, 2)] }, env);

    expect(journey.created).toHaveLength(1);
  });

  test('a failure retries with a backoff, one message at a time', async () => {
    const { worker, env } = await setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(database.store, 'insertEvent').mockRejectedValueOnce(new Error('db down'));
    const failed = message({ userId: 'u1', events: [login] }, 3);
    const next = message({ userId: 'u2', profile: { name: 'Bo' } });

    await worker.queue({ messages: [failed, next] }, env);

    expect(failed.retry).toHaveBeenCalledWith({ delaySeconds: 120 });
    expect(failed.ack).not.toHaveBeenCalled();
    expect(next.ack).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain('batch m1 failed');
  });

  test('the backoff stops growing at 15 minutes', async () => {
    const { worker, env } = await setup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(database.store, 'insertEvent').mockRejectedValueOnce(new Error('db down'));
    const failed = message({ userId: 'u1', events: [login] }, 12);

    await worker.queue({ messages: [failed] }, env);

    expect(failed.retry).toHaveBeenCalledWith({ delaySeconds: 900 });
  });

  test('a batch the contract refuses is retried towards the dead letter queue, logged without its payload', async () => {
    const { worker, env } = await setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refused = message({
      userId: 'u1',
      events: [{ event: 'login', payload: { method: 'secret', extra: 1 }, id: 'e' }],
      profile: { name: 'Ada', unknown: 'secret-value' },
    });

    await worker.queue({ messages: [refused] }, env);

    // Not acknowledged: the contract is this host's version, and a producer deployed ahead of
    // it would lose every batch. Retried, it passes once the host catches up
    expect(refused.ack).not.toHaveBeenCalled();
    expect(refused.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(String(error.mock.calls[0]?.[0])).not.toContain('secret-value');
  });

  test('a batch for an erased user is acknowledged, not retried', async () => {
    const { worker, env } = await setup();
    await database.store.mergeProfile('u1', { name: 'Ada' });
    await worker.fetch(
      new Request('http://worker/users/forget', {
        method: 'POST',
        body: JSON.stringify({ userId: 'u1' }),
      }),
      env
    );
    const late = message({ userId: 'u1', profile: { name: 'Ada' }, events: [login] });

    await worker.queue({ messages: [late] }, env);

    expect(late.ack).toHaveBeenCalledTimes(1);
    expect(late.retry).not.toHaveBeenCalled();
  });
});

describe('a late delivery', () => {
  test('carries when the trigger happened, not when it arrived', async () => {
    const { call, journey } = await setup();
    await call({ userId: 'u1', events: [login] });
    expect(journey.created[0]?.params).toMatchObject({ trigger: { event: 'login', ts: 1_000 } });
  });
});

describe('producers', () => {
  const profile = { name: 'Ada', email: 'ada@example.com' };

  test('JourneyClient.queue sends one message with its ids and times fixed', async () => {
    const send = vi.fn<JourneyQueueBinding['send']>(async () => undefined);
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue: cloudflareQueue({ send }),
    });

    await client.queue({
      userId: 'u1',
      profile,
      events: [{ event: 'login', payload: { method: 'x' } }],
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      userId: 'u1',
      profile,
      at: expect.any(Number),
      events: [
        {
          event: 'login',
          payload: { method: 'x' },
          id: expect.any(String),
          ts: expect.any(Number),
        },
      ],
    });
  });

  test('a batch the contract refuses is never sent', async () => {
    const send = vi.fn<JourneyQueueBinding['send']>(async () => undefined);
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue: cloudflareQueue({ send }),
    });

    await expect(
      client.queue({
        userId: 'u1',
        events: [{ event: 'login', payload: { method: 1 as never } }],
      })
    ).rejects.toBeInstanceOf(JourneyValidationError);
    await expect(
      client.queue({ userId: 'u1', profile: { name: 'Ada', email: 'nope' } })
    ).rejects.toBeInstanceOf(JourneyValidationError);
    expect(send).not.toHaveBeenCalled();
  });

  test('a failed send rejects, so the caller knows it was not queued', async () => {
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue: cloudflareQueue({
        send: async () => {
          throw new Error('queue down');
        },
      }),
    });
    await expect(client.queue({ userId: 'u1', profile })).rejects.toThrow('queue down');
  });

  test('JourneyClient.ingest posts the batch', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      fetch: async (url, init) => {
        calls.push({ url: url as string, body: JSON.parse(init?.body as string) });
        return Response.json({ events: [] });
      },
    });

    await client.ingest({
      userId: 'u1',
      profile,
      events: [{ event: 'login', payload: { method: 'x' }, id: 'evt', ts: 5 }],
    });

    expect(calls).toEqual([
      {
        url: 'https://wf.example/ingest',
        body: {
          userId: 'u1',
          profile,
          at: expect.any(Number),
          events: [{ event: 'login', payload: { method: 'x' }, id: 'evt', ts: 5 }],
        },
      },
    ]);
  });
});

describe('a visitor before and after sign-in', () => {
  const e2 = event<{ login: { method: string }; browse: { page: string } }>();
  const visitorContract = defineContract({
    events: {
      login: z.looseObject({ method: z.string() }),
      browse: z.looseObject({ page: z.string() }),
    },
    profile: z.strictObject({ email: z.optional(z.email()), name: z.string() }),
  });
  const open = workflow({
    id: 'open',
    reentry: { mode: 'never' },
    trigger: trigger.event(e2.browse),
  }).delay('1 hour');
  const forVisitors = workflow({
    id: 'for_visitors',
    reentry: { mode: 'never' },
    trigger: trigger.event(e2.browse, { visitors: true }),
  }).delay('1 hour');

  async function visitorSetup() {
    const journey = new FakeJourney();
    const env = { JOURNEY: journey, ENVIRONMENT: 'development' };
    const worker = journeyWorker<typeof env>({
      email: () => ({ send: async () => ({}) }),
      store: () => ({ store: database.store, close: async () => {} }),
      config: defineConfig({
        contract: visitorContract,
        workflows: [open, forVisitors],
        templates: {},
      }),
    });
    const post = async (path: string, body: unknown) =>
      worker.fetch(
        new Request(`http://worker${path}`, { method: 'POST', body: JSON.stringify(body) }),
        env
      );
    await worker.fetch(new Request('http://worker/bundle/deploy', { method: 'POST' }), env);
    return { journey, post };
  }
  const browse = (id: string) => ({ event: 'browse', payload: { page: '/' }, id, ts: 1_000 });
  const count = async (subject: string | undefined) =>
    subject === undefined ? 0 : database.store.countEvents(subject, 'browse', {});
  /** The subject an app id names now; undefined when none does. */
  const user = (userId: string) => database.store.findSubject({ userId });
  const visitor = (visitorId: string) => database.store.findSubject({ visitorId });
  const kinds = async () =>
    (
      await database.pg.query<{ kind: string }>('SELECT kind FROM workflow.subject ORDER BY kind')
    ).rows.map((row) => row.kind);

  test('a visitor enters only a workflow that asked for visitors', async () => {
    const { journey, post } = await visitorSetup();

    expect((await post('/ingest', { visitorId: 'v1', events: [browse('a')] })).status).toBe(200);

    expect(journey.created).toHaveLength(1);
    expect(journey.created[0]?.id).toMatch(/^for_visitors-/);
    const subject = await visitor('v1');
    expect(subject).toMatch(/^[0-9a-f-]{36}$/);
    expect(await database.store.getEntry('open', subject ?? '', 'a')).toBeUndefined();
    expect(await database.store.userIdOf(subject ?? '')).toBeUndefined();
  });

  test("no id at all is refused; any user id is the app's own", async () => {
    const { post } = await visitorSetup();
    expect((await post('/ingest', { events: [browse('a')] })).status).toBe(400);
    expect((await post('/ingest', { userId: 'visitor:v1', events: [] })).status).toBe(200);
    expect(await user('visitor:v1')).toBeDefined();
  });

  test('a new user takes over the visitor in place: nothing moves', async () => {
    const { post } = await visitorSetup();
    await post('/devices', { visitorId: 'v1', deviceId: 'd1', token: 't1', platform: 'ios' });
    await post('/ingest', { visitorId: 'v1', profile: { name: 'Guest' }, at: 1_000 });
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });
    const before = await visitor('v1');

    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' }, at: 2_000 });

    const { store } = database;
    const subject = await user('u1');
    expect(subject).toBe(before);
    expect(await kinds()).toEqual(['user']);
    expect(await count(subject)).toBe(1);
    expect(await store.getProfile(subject ?? '')).toEqual({ name: 'Ada' });
    expect(await store.listDevices(subject ?? '')).toEqual([{ token: 't1', platform: 'ios' }]);
    expect(await store.userIdOf(subject ?? '')).toBe('u1');
  });

  test('a visitor signing in as an existing user moves what they had to the user, once', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', profile: { name: 'Ada' }, at: 500 });
    await post('/devices', { visitorId: 'v1', deviceId: 'd1', token: 't1', platform: 'ios' });
    await post('/ingest', { visitorId: 'v1', profile: { name: 'Guest' }, at: 1_000 });
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });
    const anonymous = await visitor('v1');

    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' }, at: 2_000 });
    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });

    const { store } = database;
    const subject = await user('u1');
    expect(subject).not.toBe(anonymous);
    expect(await visitor('v1')).toBe(subject);
    // The visitor's subject stays, marked, to refuse writes still on their way
    expect(await kinds()).toEqual(['merged', 'user']);
    expect(await count(subject)).toBe(1);
    expect(await count(anonymous)).toBe(0);
    expect(await store.getProfile(subject ?? '')).toEqual({ name: 'Ada' });
    expect(await store.listDevices(subject ?? '')).toEqual([{ token: 't1', platform: 'ios' }]);
    expect(
      await store.entryOwner(
        (await store.getEntry('for_visitors', subject ?? '', 'a'))?.instanceId ?? ''
      )
    ).toBe(subject);
  });

  test('what moved wakes the waits on it, and the visitor of a dropped journey no longer wakes it', async () => {
    const { journey, post } = await visitorSetup();
    const { store } = database;
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [] });
    const [own, anonymous] = [(await user('u1')) ?? '', (await visitor('v1')) ?? ''];
    for (const [subject, instanceId] of [
      [own, 'own'],
      [anonymous, 'dup'],
    ] as const) {
      await store.enterJourney({
        occurrence: 'test',
        reentry: { mode: 'never' },
        workflow: 'w',
        subject,
        instanceId,
        hash: 'h',
        ts: 1,
      });
    }
    await store.subscribe('dup', anonymous, ['browse'], 1);
    await store.subscribe('waiting', own, ['browse'], 1);
    journey.known.add('waiting');
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });

    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' } });

    expect(journey.wakes).toContainEqual(expect.objectContaining({ id: 'waiting' }));
    expect(await store.findWakeHandles(own, 'browse')).not.toContain('dup');
  });

  test("the user's later clear of a property is not undone by the visitor's older value", async () => {
    const { post } = await visitorSetup();
    await post('/ingest', {
      visitorId: 'v1',
      profile: { name: 'Guest', email: 'a@b.co' },
      at: 1_000,
    });
    await post('/ingest', { userId: 'u1', profile: { name: 'Ada', email: null }, at: 5_000 });

    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });

    expect(await database.store.getProfile((await user('u1')) ?? '')).toEqual({ name: 'Ada' });
  });

  test('a visitor who never signs in is pruned once idle, leaving no tombstone', async () => {
    const { post } = await visitorSetup();
    const { store } = database;
    // An event no workflow for visitors is routed to: no journey of theirs is running
    await post('/ingest', { visitorId: 'idle', events: [] });
    const idle = (await visitor('idle')) ?? '';
    await store.insertEvent({ id: 'i', subject: idle, event: 'browse', ts: 1, payload: {} });
    // One with a device stays, and so does one who signed in
    await post('/devices', { visitorId: 'device', token: 'td', platform: 'ios' });
    await post('/ingest', { visitorId: 'linked', events: [browse('l')] });
    await post('/ingest', { userId: 'u1', visitorId: 'linked', profile: { name: 'A' } });
    await post('/ingest', { visitorId: 'busy', events: [] });
    const busy = (await visitor('busy')) ?? '';
    await store.enterJourney({
      occurrence: 'test',
      reentry: { mode: 'never' },
      workflow: 'x',
      subject: busy,
      instanceId: 'b',
      hash: 'h',
      ts: 1,
    });
    const future = Date.now() + 60_000;

    expect(await store.pruneAnonymous(future, 10)).toBe(1);

    expect(await visitor('idle')).toBeUndefined();
    expect(await store.countEvents(idle, 'browse', {})).toBe(0);
    expect(await store.erasureState(idle)).toBe('none');
    expect(await visitor('device')).toBeDefined();
    expect(await visitor('linked')).toBe(await user('u1'));
    expect(await visitor('busy')).toBe(busy);
    // Back after the prune: a new subject
    expect((await post('/ingest', { visitorId: 'idle', events: [browse('again')] })).status).toBe(
      200
    );
    expect(await visitor('idle')).not.toBe(idle);
  });

  test('the sweep keeps an idle visitor with their events, and forgets merged subjects', async () => {
    const { post } = await visitorSetup();
    const { store } = database;
    await post('/ingest', { visitorId: 'idle', events: [browse('i')] });
    const idle = (await visitor('idle')) ?? '';
    // A visitor who signs in as a user the engine already knows is merged into them
    await post('/ingest', { userId: 'u2', profile: { name: 'B' } });
    await post('/ingest', { visitorId: 'merging', events: [browse('m')] });
    await post('/ingest', { userId: 'u2', visitorId: 'merging', profile: { name: 'B' } });
    const merged = async () =>
      (await database.pg.query(`SELECT 1 FROM workflow.subject WHERE kind = 'merged'`)).rows.length;
    expect(await merged()).toBe(1);

    vi.useFakeTimers({ now: Date.now() + 100 * 24 * 60 * 60_000, toFake: ['Date'] });
    try {
      await sweepSegments({ JOURNEY: new FakeJourney() }, store);
    } finally {
      vi.useRealTimers();
    }

    expect(await visitor('idle')).toBe(idle);
    expect(await count(idle)).toBe(1);
    expect(await merged()).toBe(0);
  });

  test('a late report of a linked visitor reaches the user', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' } });

    await post('/ingest', { visitorId: 'v1', events: [browse('late')] });

    expect(await count(await user('u1'))).toBe(1);
    expect(await visitor('v1')).toBe(await user('u1'));
  });

  test('a visitor linked once stays with its first user', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });
    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'A' } });

    await post('/ingest', { userId: 'u2', visitorId: 'v1', profile: { name: 'B' } });

    expect(await visitor('v1')).toBe(await user('u1'));
    expect(await count(await user('u1'))).toBe(1);
    expect(await count(await user('u2'))).toBe(0);
  });

  test("an opt-out made as a visitor survives, and the user's own journey wins over the visitor's", async () => {
    const { journey, post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', events: [browse('own')] });
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });
    const anonymous = (await visitor('v1')) ?? '';
    await database.store.updateSuppressions(
      anonymous,
      'push',
      [{ topic: null, suppressed: true }],
      1
    );
    const before = journey.created.length;
    const visitorInstance = (await database.store.getEntry('for_visitors', anonymous, 'a'))
      ?.instanceId;

    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' } });

    expect(journey.created).toHaveLength(before);
    expect(await database.store.entryOwner(visitorInstance ?? '')).toBeUndefined();
    expect(await database.store.isSuppressed((await user('u1')) ?? '', 'push')).toBe(true);
  });

  test('the user is erased, and a later report of their visitor is refused', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' } });
    await post('/users/forget', { userId: 'u1' });

    expect((await post('/ingest', { visitorId: 'v1', events: [browse('late')] })).status).toBe(410);
    expect((await post('/ingest', { userId: 'u1', events: [browse('late')] })).status).toBe(410);
    expect(await visitor('v1')).toBe(await user('u1'));
  });

  test('forgetting a visitor who signed in is refused: the user is forgotten by their id', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', visitorId: 'v1', profile: { name: 'Ada' } });
    expect((await post('/users/forget', { visitorId: 'v1' })).status).toBe(409);
    await post('/ingest', { visitorId: 'v2', events: [] });
    expect((await post('/users/forget', { visitorId: 'v2' })).status).toBe(200);
    expect(await database.store.erasureState((await visitor('v2')) ?? '')).toBe('erased');
  });

  test('visitors stay out of the segment sweep', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });
    await post('/ingest', { userId: 'u1', events: [browse('b')] });

    // A segment everyone is in, seeded over every known user
    await database.pg.query(
      `INSERT INTO workflow.segment (id, condition, hash, seeding_since, seed_cursor)
       VALUES ('everyone', '{"type":"and","conditions":[]}', 'h', now(), NULL)`
    );
    while ((await database.store.segments.seed(Date.now())) !== undefined);
    const members = await database.pg.query<{ subject_id: string }>(
      `SELECT subject_id FROM workflow.segment_member WHERE segment = 'everyone'`
    );
    expect(members.rows.map((row) => row.subject_id)).toEqual([await user('u1')]);
  });

  const everyone = () =>
    database.pg.query(
      `INSERT INTO workflow.segment (id, condition, hash) VALUES ('everyone', '{"type":"and","conditions":[]}', 'h')`
    );
  const members = async () =>
    (
      await database.pg.query<{ subject_id: string }>(
        `SELECT subject_id FROM workflow.segment_member WHERE segment = 'everyone'`
      )
    ).rows.map((row) => row.subject_id);

  test('a new user enters their segments as they sign in, not at their next write', async () => {
    const { post } = await visitorSetup();
    await everyone();
    await post('/ingest', { visitorId: 'v1', profile: { name: 'Ada' } });
    expect(await members()).toEqual([]);

    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });

    expect(await members()).toEqual([await user('u1')]);
  });

  test("a sign-in wakes the waits on the user's id, in place or merged", async () => {
    const userIdKnown = { type: 'property', path: 'userId', op: 'exists' } as const;
    expect(relevantEvents(userIdKnown as never, new Map())).toEqual([
      profileUpdatedEvent('userId'),
    ]);
    const { journey, post } = await visitorSetup();
    const { store } = database;
    await post('/ingest', { userId: 'u2', events: [] });
    for (const [visitorId, handle] of [
      ['v1', 'promoted'],
      ['v2', 'merged'],
    ] as const) {
      await post('/ingest', { visitorId, events: [] });
      await store.subscribe(
        handle,
        (await visitor(visitorId)) ?? '',
        [profileUpdatedEvent('userId')],
        1
      );
      journey.known.add(handle);
    }

    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });
    await post('/ingest', { userId: 'u2', visitorId: 'v2', events: [] });

    const woke = journey.wakes.map((wake) => wake.id);
    expect(woke).toContain('promoted');
    expect(woke).toContain('merged');
  });

  test('reading the subscriptions of an id never seen makes nobody', async () => {
    const { journey } = await visitorSetup();
    const worker = journeyWorker<{ JOURNEY: FakeJourney; ENVIRONMENT: string }>({
      email: () => ({ send: async () => ({}) }),
      store: () => ({ store: database.store, close: async () => {} }),
      config: defineConfig({ contract: visitorContract, workflows: [open], templates: {} }),
    });
    const response = await worker.fetch(new Request('http://worker/subscriptions/stranger'), {
      JOURNEY: journey,
      ENVIRONMENT: 'development',
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ email: { all: true }, push: { all: true } });
    expect(await user('stranger')).toBeUndefined();
    expect(await kinds()).toEqual([]);
  });

  test('forgetting a visitor who signs in meanwhile erases nobody', async () => {
    const { post } = await visitorSetup();
    const { store } = database;
    await post('/ingest', { visitorId: 'v1', profile: { name: 'Ada' } });
    // The forget resolved them as a visitor; the sign-in lands before its tombstone
    const { subject, anonymous } = await store.resolveSubject({ visitorId: 'v1' }, Date.now());
    expect(anonymous).toBe(true);
    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });

    expect(await store.requestErasure(subject, Date.now(), { anonymous: true })).toBe(false);

    expect(await store.erasureState(subject)).toBe('none');
    expect(await profileOf('u1')).toEqual({ name: 'Ada' });
  });

  test('an event on its way while the visitor merges into a user reaches the user', async () => {
    const { post } = await visitorSetup();
    const { store } = database;
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [] });
    // The batch resolved the visitor before the sign-in merged them
    const stale = await store.resolveSubject({ visitorId: 'v1' }, Date.now());
    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });
    await expect(
      store.insertEvent({ id: 'x', subject: stale.subject, event: 'browse', ts: 1, payload: {} })
    ).rejects.toBeInstanceOf(SubjectMergedError);
    let first = true;
    const racing = Object.assign(Object.create(store) as typeof store, {
      resolveSubject: async (...args: Parameters<typeof store.resolveSubject>) => {
        if (!first) return store.resolveSubject(...args);
        first = false;
        return stale;
      },
    });
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' };

    await ingestBatch(env, { visitorId: 'v1', events: [browse('late')] }, racing);

    expect(await count(await user('u1'))).toBe(1);
    expect(await count(stale.subject)).toBe(0);
  });

  /** The store, with the visitor merged into `u1` right after the first event is stored. */
  function mergingAfterFirstEvent() {
    const { store } = database;
    let merged = false;
    return Object.assign(Object.create(store) as typeof store, {
      insertEvent: async (...args: Parameters<typeof store.insertEvent>) => {
        const stored = await store.insertEvent(...args);
        if (!merged) {
          merged = true;
          await store.resolveSubject({ userId: 'u1', visitorId: 'v1' }, Date.now());
        }
        return stored;
      },
    });
  }

  test('a merge between storing an event and entering its journey is not taken for an erasure', async () => {
    const { journey, post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [] });
    const env = { JOURNEY: journey, ENVIRONMENT: 'development' };

    await ingestBatch(env, { visitorId: 'v1', events: [browse('a')] }, mergingAfterFirstEvent());

    const subject = (await user('u1')) ?? '';
    expect(await count(subject)).toBe(1);
    expect(await database.store.getEntry('for_visitors', subject, 'a')).toBeDefined();
  });

  test('a batch applied again after a merge repeats its events, not adds to them', async () => {
    const { journey, post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [] });
    const env = { JOURNEY: journey, ENVIRONMENT: 'development' };
    const unnamed = { event: 'browse', payload: { page: '/' }, ts: 1_000 };

    await ingestBatch(
      env,
      { visitorId: 'v1', events: [unnamed, unnamed] },
      mergingAfterFirstEvent()
    );

    expect(await count(await user('u1'))).toBe(2);
  });

  test('a visitor pruned while their batch resolves them is someone new, not a lost write', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { visitorId: 'v1', events: [] });
    const old = (await visitor('v1')) ?? '';
    // The prune lands between the lookup and the touch that keeps them
    const pruning = new Proxy(database.client, {
      get(target, key) {
        if (key !== 'query') return Reflect.get(target, key);
        return async (text: string, params?: unknown[]) => {
          if (text.includes('SET seen_at = GREATEST')) {
            await database.store.pruneAnonymous(Date.now() + 60_000, 10);
          }
          return target.query(text, params);
        };
      },
    });
    const store = new PostgresJourneyStore(pruning);

    const resolved = await store.resolveSubject({ visitorId: 'v1' }, Date.now());

    expect(resolved.subject).not.toBe(old);
    expect(await visitor('v1')).toBe(resolved.subject);
    expect(await kinds()).toEqual(['anonymous']);
  });

  test("a late sign-in report does not date the merged subject's marker in the past", async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [] });

    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [], at: 1_000 });
    await database.store.pruneAnonymous(Date.now() - 60_000, 10);

    expect(await kinds()).toEqual(['merged', 'user']);
  });

  test("the journey's reporting written for the visitor during a merge lands on the user", async () => {
    const { post } = await visitorSetup();
    const { store } = database;
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [browse('a')] });
    const stale = (await visitor('v1')) ?? '';
    const instanceId = (await store.getEntry('for_visitors', stale, 'a'))?.instanceId ?? '';
    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });
    const own = (await user('u1')) ?? '';

    // The runner read its owner before the merge
    await store.reporting.instanceStarted({
      workflow: 'for_visitors',
      instanceId,
      subject: stale,
      at: 1,
    });
    const id = await store.reporting.recordMessage({
      idempotencyKey: 'k',
      workflow: 'for_visitors',
      instanceId,
      nodeId: 'n',
      template: 't',
      channel: 'push',
      subject: stale,
      topic: null,
      sentAt: Date.now(),
    });

    const owners = await database.pg.query<{ subject_id: string }>(
      `SELECT subject_id FROM workflow.instance WHERE instance_id = $1
       UNION ALL SELECT subject_id FROM workflow.message WHERE id = $2`,
      [instanceId, id]
    );
    expect(owners.rows.map((row) => row.subject_id)).toEqual([own, own]);
  });

  test('a late batch does not make a visitor look idle again', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { visitorId: 'v1', events: [] });
    const subject = (await visitor('v1')) ?? '';
    const seen = async () =>
      (
        await database.pg.query<{ seen: string }>(
          `SELECT extract(epoch FROM seen_at) * 1000 AS seen FROM workflow.subject WHERE id = $1`,
          [subject]
        )
      ).rows[0]?.seen;
    const before = Number(await seen());

    await post('/ingest', { visitorId: 'v1', profile: { name: 'Old' }, at: 1_000 });

    expect(Number(await seen())).toBeGreaterThanOrEqual(before);
    expect(await database.store.pruneAnonymous(Date.now() - 60_000, 10)).toBe(0);
    expect(await visitor('v1')).toBe(subject);
  });

  test('a merged subject is dropped once idle', async () => {
    const { post } = await visitorSetup();
    await post('/ingest', { userId: 'u1', events: [] });
    await post('/ingest', { visitorId: 'v1', events: [] });
    await post('/ingest', { userId: 'u1', visitorId: 'v1', events: [] });
    expect(await kinds()).toEqual(['merged', 'user']);

    await database.store.pruneAnonymous(Date.now() + 60_000, 10);

    expect(await kinds()).toEqual(['user']);
  });
});

describe('one row per device, holding its current owner', () => {
  const register = (store: typeof database.store, device: object) => {
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' };
    return registerDevice(env, device as never, store);
  };
  const devicesOf = async (ids: { userId?: string; visitorId?: string }) => {
    const subject = await database.store.findSubject(ids);
    return subject === undefined ? [] : database.store.listDevices(subject);
  };

  test('a new token of a device replaces the old one', async () => {
    const { store } = database;
    await register(store, { userId: 'u1', deviceId: 'd1', token: 'old', platform: 'ios' });
    await register(store, { userId: 'u1', deviceId: 'd1', token: 'new', platform: 'ios' });
    expect(await devicesOf({ userId: 'u1' })).toEqual([{ token: 'new', platform: 'ios' }]);
  });

  test("naming another owner's device id does not touch their token", async () => {
    const { store } = database;
    await register(store, { userId: 'a', deviceId: 'd1', token: 'theirs', platform: 'ios' });

    await register(store, { visitorId: 'x', deviceId: 'd1', token: 'mine', platform: 'ios' });

    expect(await devicesOf({ userId: 'a' })).toEqual([{ token: 'theirs', platform: 'ios' }]);
    expect(await devicesOf({ visitorId: 'x' })).toEqual([{ token: 'mine', platform: 'ios' }]);
  });

  test('a token signed out of gives way to the same device under a new token', async () => {
    const { store } = database;
    await register(store, { userId: 'a', deviceId: 'd1', token: 'old', platform: 'ios' });
    await store.unbindDevice('old', Date.now());

    await register(store, { visitorId: 'v', deviceId: 'd1', token: 'new', platform: 'ios' });

    const rows = await database.pg.query<{ token: string }>('SELECT token FROM workflow.device');
    expect(rows.rows).toEqual([{ token: 'new' }]);
  });

  test('A signed out, then B on the same device: A no longer reaches it', async () => {
    const { store } = database;
    await register(store, {
      userId: 'a',
      visitorId: 'v1',
      deviceId: 'd1',
      token: 't',
      platform: 'ios',
    });
    const a = await store.findSubject({ userId: 'a' });
    // Signing out hands the device to a new anonymous subject: it is still reachable, not as A
    const anonymous = await store.unbindDevice('t', Date.now());
    expect(anonymous).toBe(a);
    expect(await devicesOf({ userId: 'a' })).toEqual([]);
    const owners = await database.pg.query<{ kind: string }>(
      'SELECT s.kind FROM workflow.device d JOIN workflow.subject s ON s.id = d.subject_id'
    );
    expect(owners.rows).toEqual([{ kind: 'anonymous' }]);

    await register(store, { visitorId: 'v2', deviceId: 'd1', token: 't', platform: 'ios' });
    expect(await devicesOf({ visitorId: 'v2' })).toEqual([{ token: 't', platform: 'ios' }]);

    await register(store, {
      userId: 'b',
      visitorId: 'v2',
      deviceId: 'd1',
      token: 't',
      platform: 'ios',
    });
    expect(await devicesOf({ userId: 'b' })).toEqual([{ token: 't', platform: 'ios' }]);
    expect(await devicesOf({ userId: 'a' })).toEqual([]);
  });

  test('registering keeps when the device first appeared', async () => {
    const { store } = database;
    await register(store, { userId: 'u1', token: 't', platform: 'ios' });
    const [first] = await database.pg
      .query<{ created_at: string; updated_at: string }>(
        'SELECT created_at, updated_at FROM workflow.device'
      )
      .then((r) => r.rows);
    await register(store, { userId: 'u2', token: 't', platform: 'android' });
    const [next] = await database.pg
      .query<{ created_at: string; updated_at: string }>(
        'SELECT created_at, updated_at FROM workflow.device'
      )
      .then((r) => r.rows);
    expect(next.created_at).toEqual(first.created_at);
    expect(new Date(next.updated_at).getTime()).toBeGreaterThanOrEqual(
      new Date(first.updated_at).getTime()
    );
  });
});

import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { JourneyClient, JourneyClientError, JourneyValidationError } from '../src/client';
import { defineContract } from '../src/contract';

function stub(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    calls.push({ url: href, init: init ?? {} });
    return new Response(JSON.stringify(body), { status });
  };
  return { calls, fetchFn };
}

describe('JourneyClient', () => {
  test('ingest posts JSON with the bearer to the Worker', async () => {
    const { calls, fetchFn } = stub(200, { id: 'evt-1', stored: true, woke: 0, started: [] });
    const client = new JourneyClient({ origin: 'https://wf.example/', token: 't', fetch: fetchFn });

    const result = await client.ingest({
      userId: 'u1',
      profile: { email: 'a@example.com', plan: null },
      events: [{ event: 'login', payload: { method: 'email' }, id: 'evt-1', ts: 5 }],
    });

    expect(result).toEqual({ id: 'evt-1', stored: true, woke: 0, started: [] });
    expect(calls.map((c) => c.url)).toEqual(['https://wf.example/ingest']);
    expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer t' });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      userId: 'u1',
      profile: { email: 'a@example.com', plan: null },
      at: expect.any(Number),
      events: [{ event: 'login', payload: { method: 'email' }, id: 'evt-1', ts: 5 }],
    });
  });

  test('registerDevice posts who holds the device, its id, the token and the platform', async () => {
    const { calls, fetchFn } = stub(200, { ok: true, woke: 0 });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    await client.registerDevice({ userId: 'u1', token: 'tok', platform: 'ios' });
    await client.registerDevice({
      visitorId: 'v1',
      deviceId: 'd1',
      token: 'tok',
      platform: 'ios',
    });

    expect(calls.map((c) => c.url)).toEqual([
      'https://wf.example/devices',
      'https://wf.example/devices',
    ]);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      userId: 'u1',
      token: 'tok',
      platform: 'ios',
    });
    expect(JSON.parse(calls[1]?.init.body as string)).toEqual({
      visitorId: 'v1',
      deviceId: 'd1',
      token: 'tok',
      platform: 'ios',
    });
  });

  test('a non-2xx answer becomes an error carrying status and body', async () => {
    const { fetchFn } = stub(401, { error: 'unauthorized' });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    await expect(client.ingest({ userId: 'u1' })).rejects.toBeInstanceOf(JourneyClientError);
    await expect(client.ingest({ userId: 'u1' })).rejects.toMatchObject({
      status: 401,
      path: '/ingest',
    });
  });
});

describe('JourneyClient subscriptions', () => {
  test('getSubscriptions is a bare GET; setSubscriptions a PUT of the patch, both on the encoded user id', async () => {
    const state = {
      email: { all: true, topics: { promotions: false, newsletter: true } },
    };
    const { calls, fetchFn } = stub(200, state);
    const client = new JourneyClient({ origin: 'https://wf.example', token: 't', fetch: fetchFn });

    expect(await client.getSubscriptions('a/b')).toEqual(state);
    expect(
      await client.setSubscriptions('a/b', { email: { topics: { promotions: false } } })
    ).toEqual(state);

    expect(calls.map((c) => [c.url, c.init.method])).toEqual([
      ['https://wf.example/subscriptions/a%2Fb', 'GET'],
      ['https://wf.example/subscriptions/a%2Fb', 'PUT'],
    ]);
    expect(calls[0]?.init.body).toBeUndefined();
    expect(calls[0]?.init.headers).toEqual({ authorization: 'Bearer t' });
    expect(JSON.parse(calls[1]?.init.body as string)).toEqual({
      email: { topics: { promotions: false } },
    });
    expect(calls[1]?.init.headers).toMatchObject({ 'content-type': 'application/json' });
  });

  test('the by-message pair does the same on /subscriptions/by-message/<id>, answering the copy too', async () => {
    const state = {
      email: { all: true, topics: { promotions: false, newsletter: true } },
      push: { all: true, topics: { promotions: true, newsletter: true } },
      message: { channel: 'email', topic: 'promotions' },
    };
    const { calls, fetchFn } = stub(200, state);
    const client = new JourneyClient({ origin: 'https://wf.example', token: 't', fetch: fetchFn });
    const id = '0190a3b8-0000-7000-8000-000000000001';
    expect(await client.getSubscriptionsByMessage(id)).toEqual(state);
    expect(await client.setSubscriptionsByMessage(id, { email: { all: false } })).toEqual(state);
    expect(calls.map((c) => [c.url, c.init.method])).toEqual([
      [`https://wf.example/subscriptions/by-message/${id}`, 'GET'],
      [`https://wf.example/subscriptions/by-message/${id}`, 'PUT'],
    ]);
    expect(JSON.parse(calls[1]?.init.body as string)).toEqual({ email: { all: false } });
    // A 404 — no such copy, erased, or transactional — is the error the page shows as expired
    const gone = stub(404, { error: 'unknown message' });
    const expired = new JourneyClient({ origin: 'https://wf.example', fetch: gone.fetchFn });
    const error = await expired.getSubscriptionsByMessage('nope').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JourneyClientError);
    expect((error as JourneyClientError).status).toBe(404);
  });

  test('with a contract, a topic it does not declare is refused before any request', async () => {
    const contract = defineContract({
      events: {},
      profile: z.strictObject({}),
      subscriptions: { topics: ['promotions', 'newsletter'] },
    });
    const { calls, fetchFn } = stub(200, {});
    const client = new JourneyClient({ origin: 'https://wf.example', contract, fetch: fetchFn });
    const error = await client
      .setSubscriptions('u1', { email: { topics: { digest: false } as never } })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JourneyValidationError);
    expect((error as JourneyValidationError).issues).toEqual([
      { path: 'email.topics.digest', message: 'not a declared topic' },
    ]);
    expect(calls).toEqual([]);
    const pushError = await client
      .setSubscriptions('u1', { push: { all: false, topics: { digest: false } as never } })
      .catch((e: unknown) => e);
    expect((pushError as JourneyValidationError).issues).toEqual([
      { path: 'push.topics.digest', message: 'not a declared topic' },
    ]);
    expect(calls).toEqual([]);
    await client.setSubscriptions('u1', { push: { topics: { promotions: false } } });
    expect(calls).toHaveLength(1);
    await client.setSubscriptions('u1', { email: { all: false, topics: { newsletter: false } } });
    expect(calls).toHaveLength(2);
    // The by-message variant is checked the same way
    const byMessage = await client
      .setSubscriptionsByMessage('m1', { email: { topics: { digest: false } as never } })
      .catch((e: unknown) => e);
    expect(byMessage).toBeInstanceOf(JourneyValidationError);
    expect(calls).toHaveLength(2);
    await client.setSubscriptionsByMessage('m1', { email: { topics: { promotions: false } } });
    expect(calls).toHaveLength(3);
  });
});

describe('JourneyClient.devices and JourneyClient.subscriptions', () => {
  test('devices.register, unbind and remove post to the device routes', async () => {
    const { calls, fetchFn } = stub(200, { ok: true, woke: 0 });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });
    await client.devices.register({ userId: 'u1', deviceId: 'd1', token: 'tok', platform: 'web' });
    await client.devices.unbind('tok');
    await client.devices.remove('tok');
    expect(calls.map((c) => [c.url, JSON.parse(c.init.body as string)])).toEqual([
      [
        'https://wf.example/devices',
        { userId: 'u1', deviceId: 'd1', token: 'tok', platform: 'web' },
      ],
      ['https://wf.example/devices/unbind', { token: 'tok' }],
      ['https://wf.example/devices/remove', { token: 'tok' }],
    ]);
  });

  test('subscriptions.get reads by user id, or by message id', async () => {
    const { calls, fetchFn } = stub(200, {});
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });
    await client.subscriptions.get('a/b');
    await client.subscriptions.get({ messageId: 'm 1' });
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['GET', 'https://wf.example/subscriptions/a%2Fb'],
      ['GET', 'https://wf.example/subscriptions/by-message/m%201'],
    ]);
  });

  test('unsubscribe and subscribe post every entry as named, one or many', async () => {
    const { calls, fetchFn } = stub(200, { ok: true, applied: 1, skipped: [] });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });
    await client.subscriptions.unsubscribe({ userId: 'u1', channel: 'email' });
    await client.subscriptions.unsubscribe([
      { userId: 'u2', channel: 'push', topic: 'tips', at: 5 },
      { messageId: 'm1', all: true },
    ]);
    await client.subscriptions.subscribe({ userId: 'u1', channel: 'email' });
    expect(calls.map((c) => [c.url, JSON.parse(c.init.body as string)])).toEqual([
      [
        'https://wf.example/subscriptions/unsubscribe',
        { entries: [{ userId: 'u1', channel: 'email' }] },
      ],
      [
        'https://wf.example/subscriptions/unsubscribe',
        {
          entries: [
            { userId: 'u2', channel: 'push', topic: 'tips', at: 5 },
            { messageId: 'm1', all: true },
          ],
        },
      ],
      [
        'https://wf.example/subscriptions/subscribe',
        { entries: [{ userId: 'u1', channel: 'email' }] },
      ],
    ]);
  });

  test('a long import goes out in requests of 1000, and skipped positions index the whole array', async () => {
    const calls: unknown[][] = [];
    const fetchFn: typeof fetch = async (_url, init) => {
      const { entries } = JSON.parse(init?.body as string) as { entries: unknown[] };
      calls.push(entries);
      // The server skips the first entry of each request
      return new Response(
        JSON.stringify({
          ok: true,
          applied: entries.length - 1,
          skipped: [{ index: 0, reason: 'erased' }],
        })
      );
    };
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });
    const entries = Array.from({ length: 2500 }, (_, i) => ({
      userId: `u${i}`,
      channel: 'email' as const,
    }));
    const result = await client.subscriptions.unsubscribe(entries);
    expect(calls.map((c) => c.length)).toEqual([1000, 1000, 500]);
    expect(result).toEqual({
      ok: true,
      applied: 2497,
      skipped: [
        { index: 0, reason: 'erased' },
        { index: 1000, reason: 'erased' },
        { index: 2000, reason: 'erased' },
      ],
    });
  });

  test('a bad time or id anywhere in a long import refuses it before the first request', async () => {
    const { calls, fetchFn } = stub(200, { ok: true, applied: 0, skipped: [] });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });
    const entries = [
      ...Array.from({ length: 1000 }, (_, i) => ({ userId: `u${i}`, channel: 'email' as const })),
      { userId: 'late', channel: 'email' as const, at: -1 },
      { userId: '', channel: 'push' as const },
      { messageId: '' },
      { userId: 'soon', channel: 'email' as const, at: Date.now() + 3_600_000 },
    ];
    const error = await client.subscriptions.unsubscribe(entries).catch((e: unknown) => e);
    expect((error as JourneyValidationError).issues).toEqual([
      {
        path: '[1000].at',
        message: 'must be a non-negative integer no later than 5 minutes in the future',
      },
      { path: '[1001].userId', message: 'must be a non-empty string' },
      { path: '[1002].messageId', message: 'must be a non-empty string' },
      {
        path: '[1003].at',
        message: 'must be a non-negative integer no later than 5 minutes in the future',
      },
    ]);
    const subscribe = await client.subscriptions
      .subscribe({ userId: 'u1', channel: 'email', at: 1 } as never)
      .catch((e: unknown) => e);
    expect((subscribe as JourneyValidationError).issues).toEqual([
      { path: '[0].at', message: 'only an unsubscribe takes a time' },
    ]);
    expect(calls).toEqual([]);
  });

  test('with a contract, an undeclared topic or an unknown channel refuses the whole array before any request', async () => {
    const contract = defineContract({
      events: {},
      profile: z.strictObject({}),
      subscriptions: { topics: ['promotions', 'newsletter'] },
    });
    const { calls, fetchFn } = stub(200, { ok: true, applied: 0, skipped: [] });
    const client = new JourneyClient({ origin: 'https://wf.example', contract, fetch: fetchFn });
    const error = await client.subscriptions
      .unsubscribe([
        { userId: 'u1', channel: 'email', topic: 'promotions' },
        { userId: 'u2', channel: 'email', topic: 'digest' as never },
        { userId: 'u3', channel: 'sms' as never },
      ])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JourneyValidationError);
    expect((error as JourneyValidationError).issues).toEqual([
      { path: '[1].topic', message: 'not a declared topic' },
      { path: '[2].channel', message: 'not a subscription channel' },
    ]);
    expect(calls).toEqual([]);
  });
  test('messages.sendEmail posts the template, recipient and props with the Idempotency-Key', async () => {
    const answer = { replayed: false, messages: [{ messageId: 'm1', status: 'sent' }] };
    const { calls, fetchFn } = stub(200, answer);
    const client = new JourneyClient({ origin: 'https://wf.example', token: 't', fetch: fetchFn });

    const result = await client.messages.sendEmail('sign_in_code', {
      userId: 'u1',
      email: 'new@acme.test',
      props: { code: '482913' },
      idempotencyKey: 'signup-v1',
      tag: 'sign_up',
    });

    expect(result).toEqual({ data: answer });
    expect(calls[0]?.url).toBe('https://wf.example/messages/email');
    expect(calls[0]?.init.headers).toMatchObject({
      authorization: 'Bearer t',
      'idempotency-key': 'signup-v1',
    });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      template: 'sign_in_code',
      userId: 'u1',
      email: 'new@acme.test',
      props: { code: '482913' },
      tag: 'sign_up',
    });
  });

  test('broadcasts.launch posts the confirmed audience and the time, and answers a refusal', async () => {
    const { calls, fetchFn } = stub(409, {
      error: 'the audience is 5 now, not the 2 confirmed: preview again',
      code: 'audience_changed',
      audience: 5,
    });
    const client = new JourneyClient({ origin: 'https://wf.example', token: 't', fetch: fetchFn });

    const result = await client.broadcasts.launch('monthly update', {
      confirm: 2,
      at: new Date('2026-12-02T09:00:00Z'),
    });

    expect(result).toEqual({
      error: {
        code: 'audience_changed',
        message: 'the audience is 5 now, not the 2 confirmed: preview again',
        status: 409,
      },
    });
    expect(calls[0]?.url).toBe('https://wf.example/broadcasts/monthly%20update/launch');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      confirm: 2,
      at: '2026-12-02T09:00:00.000Z',
    });
  });

  test('broadcasts.preview, get and cancel reach their routes and answer data', async () => {
    const { calls, fetchFn } = stub(200, { id: 'news', audience: 3 });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    expect(await client.broadcasts.preview('news')).toEqual({ data: { id: 'news', audience: 3 } });
    await client.broadcasts.get('news');
    await client.broadcasts.cancel('news');
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['POST', 'https://wf.example/broadcasts/news/preview'],
      ['GET', 'https://wf.example/broadcasts/news'],
      ['POST', 'https://wf.example/broadcasts/news/cancel'],
    ]);
  });

  test('messages.sendPush without props or a key sends empty props and a key of its own', async () => {
    const { calls, fetchFn } = stub(200, { replayed: false, messages: [] });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    await client.messages.sendPush('ping', { userId: 'u1' });

    expect(calls[0]?.url).toBe('https://wf.example/messages/push');
    expect(calls[0]?.init.headers).toMatchObject({ 'idempotency-key': expect.any(String) });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      template: 'ping',
      userId: 'u1',
      props: {},
    });
  });

  test('messages.sendEmail never throws: a refusal is an error with its code, not retried', async () => {
    const { calls, fetchFn } = stub(400, {
      error: 'has a topic',
      code: 'template_not_transactional',
    });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    const result = await client.messages.sendEmail('digest', {
      userId: 'u1',
      email: 'a@acme.test',
    });

    expect(result).toEqual({
      error: { code: 'template_not_transactional', message: 'has a topic', status: 400 },
    });
    expect(calls).toHaveLength(1);
  });

  test('a failure on the way is retried under the same key until it passes', async () => {
    const keys: (string | undefined)[] = [];
    const answers: (() => Response)[] = [
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response('Bad gateway', { status: 502 }),
      () => new Response(JSON.stringify({ replayed: false, messages: [] }), { status: 200 }),
    ];
    const fetchFn: typeof fetch = async (_url, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      keys.push(headers['idempotency-key']);
      const answer = answers[keys.length - 1];
      if (answer === undefined) throw new Error('one request too many');
      return answer();
    };
    const client = new JourneyClient({
      origin: 'https://wf.example',
      fetch: fetchFn,
      retry: { delayMs: 0 },
    });

    const result = await client.messages.sendEmail('sign_in_code', {
      userId: 'u1',
      email: 'a@acme.test',
    });

    expect(result).toEqual({ data: { replayed: false, messages: [] } });
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  test('past the retries, the last failure is the error', async () => {
    const send = (fetchFn: typeof fetch) =>
      new JourneyClient({
        origin: 'https://wf.example',
        fetch: fetchFn,
        retry: { retries: 1, delayMs: 0 },
      }).messages.sendEmail('sign_in_code', { userId: 'u1', email: 'a@acme.test' });

    const provider = stub(503, { error: 'down', code: 'provider_unavailable' });
    expect(await send(provider.fetchFn)).toEqual({
      error: { code: 'provider_unavailable', message: 'down', status: 503 },
    });
    expect(provider.calls).toHaveLength(2);

    const offline = await send(async () => {
      throw new TypeError('fetch failed');
    });
    expect(offline.error).toMatchObject({ code: 'network_error', status: undefined });

    const slow = await send(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    expect(slow.error).toMatchObject({ code: 'timeout' });
  });

  test('messages.sendEmail without a userId sends none', async () => {
    const { calls, fetchFn } = stub(200, { replayed: false, messages: [] });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    await client.messages.sendEmail('sign_up_code', { email: 'new@acme.test' });

    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      template: 'sign_up_code',
      email: 'new@acme.test',
      props: {},
    });
  });

  test('messages.opened reports a push tapped open', async () => {
    const { calls, fetchFn } = stub(200, { ok: true, recorded: true });
    const client = new JourneyClient({ origin: 'https://wf.example', fetch: fetchFn });

    await client.messages.opened('u1', 'm1');

    expect(calls[0]?.url).toBe('https://wf.example/messages/opened');
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ userId: 'u1', messageId: 'm1' });
  });
});

import { createElement } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { OutboundMessage, SendResult } from '../src/engine/ports';
import { UnansweredSendError } from '../src/engine/retry';
import { createJourneyHost } from '../src/host/journey-host';
import { defineConfig, defineContract, emailTemplate, pushTemplate } from '../src/index';
import { makeEnv } from './fake-cloudflare';
import { type PgliteDatabase, pgliteDatabase, seedUsers, truncateAll } from './pglite';

/**
 * Transactional messages by API (`POST /messages/email`, `POST /messages/push`): only a
 * transactional template, its props checked, one person, at most once under an Idempotency-Key.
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
  await seedUsers(database.client);
});

const contract = defineContract({
  events: {},
  profile: z.strictObject({ email: z.email().optional() }),
  subscriptions: { topics: ['news'] },
});
const loginCode = emailTemplate({
  id: 'login_code',
  transactional: true,
  sensitive: true,
  from: 'hi@acme.test',
  title: 'Login code',
  props: z.strictObject({ code: z.string().check(z.length(6)) }),
  subject: ({ code }) => `Your code is ${code}`,
  preview: { code: '123456' },
  component: ({ code }) => createElement('p', null, code),
});
const receipt = emailTemplate({
  id: 'receipt',
  transactional: true,
  redelivery: 'skip',
  from: 'hi@acme.test',
  title: 'Receipt',
  props: z.strictObject({}),
  subject: 'Receipt',
  preview: {},
  component: () => createElement('p', null, 'paid'),
});
const digest = emailTemplate({
  id: 'digest',
  topic: 'news',
  from: 'hi@acme.test',
  title: 'Digest',
  props: z.strictObject({}),
  subject: 'Digest',
  preview: {},
  component: () => createElement('p', null, 'news'),
});
const shipped = pushTemplate({
  id: 'order_shipped',
  transactional: true,
  title: 'Order shipped',
  props: z.strictObject({ order: z.string() }),
  preview: { order: 'A1' },
  content: ({ order }) => ({ title: 'Shipped', body: `Order ${order} is on its way` }),
});
const config = defineConfig({
  contract,
  workflows: [],
  templates: { email: { loginCode, receipt, digest }, push: { shipped } },
});

type Behavior = (message: OutboundMessage) => Promise<void | SendResult>;

function host(behavior: Behavior = async () => ({ delivered: true, providerMessageId: 'p1' })) {
  const { env } = makeEnv({ ENVIRONMENT: 'development' });
  const sent: OutboundMessage[] = [];
  const store = database.store;
  const journeyHost = createJourneyHost({
    config,
    messages: () => ({
      async send(message) {
        sent.push(message);
        return behavior(message);
      },
    }),
    store: () => store,
  });
  const call = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {}
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await journeyHost.handle(
      new Request(`https://worker.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
      env,
      store
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { call, sent, store };
}

const messageRows = async () =>
  database.client.query<{
    workflow: string;
    node_id: string;
    template: string;
    topic: string | null;
    subject_id: string;
  }>('SELECT workflow, node_id, template, topic, subject_id FROM workflow.message ORDER BY id');

describe('POST /messages/email', () => {
  test("sends a transactional template to the request's address, never the profile's", async () => {
    const { call, sent, store } = host();
    await store.mergeProfile('u1', { email: 'old@acme.test' });
    const response = await call('/messages/email', {
      template: 'login_code',
      userId: 'u1',
      email: 'ada@acme.test',
      props: { code: '482913' },
      tag: 'sign_in',
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      replayed: false,
      messages: [{ messageId: expect.any(String), status: 'sent' }],
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      workflow: '$transactional',
      nodeId: 'sign_in',
      channel: 'email',
      template: 'login_code',
      props: { code: '482913' },
      recipient: 'ada@acme.test',
      topic: null,
      sensitive: true,
    });
    expect(sent[0]?.tracking?.messageId).toBe(
      (response.body.messages as { messageId: string }[])[0]?.messageId
    );
    expect(await messageRows()).toEqual([
      {
        workflow: '$transactional',
        node_id: 'sign_in',
        template: 'login_code',
        topic: null,
        subject_id: 'u1',
      },
    ]);
  });

  test('without a userId, the copy belongs to the address: the same subject each time', async () => {
    const { call, sent } = host();
    const signUp = { template: 'login_code', email: 'New@Acme.test', props: { code: '000111' } };
    expect((await call('/messages/email', signUp)).status).toBe(200);
    expect((await call('/messages/email', { ...signUp, email: ' new@acme.test ' })).status).toBe(
      200
    );
    expect(sent.map((message) => message.recipient)).toEqual(['New@Acme.test', ' new@acme.test ']);
    expect(sent[0]?.subject).toBe(sent[1]?.subject);
    const subjects = await database.client.query<{ kind: string }>(
      'SELECT kind FROM workflow.subject WHERE id = $1',
      [sent[0]?.subject]
    );
    expect(subjects).toEqual([{ kind: 'anonymous' }]);
    // The identity holds a digest, never the address
    const identities = await database.client.query<{ kind: string; value: string }>(
      'SELECT kind, value FROM workflow.identity WHERE subject_id = $1',
      [sent[0]?.subject]
    );
    expect(identities).toEqual([{ kind: 'email', value: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  });

  test('ignores opt-outs: a code goes out whatever the user unsubscribed from', async () => {
    const { call, sent, store } = host();
    await store.updateSuppressions('u1', 'email', [{ topic: null, suppressed: true }], Date.now());
    const response = await call('/messages/email', {
      template: 'login_code',
      userId: 'u1',
      email: 'ada@acme.test',
      props: { code: '482913' },
    });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test('refuses a template with a topic, an unknown one and wrong props, each with its code', async () => {
    const { call, sent } = host();
    const marketing = await call('/messages/email', {
      template: 'digest',
      userId: 'u1',
      email: 'ada@acme.test',
    });
    expect(marketing.status).toBe(400);
    expect(marketing.body.code).toBe('template_not_transactional');

    const unknown = await call('/messages/email', {
      template: 'nope',
      userId: 'u1',
      email: 'ada@acme.test',
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('template_not_found');

    // A push template is not an email one
    const push = await call('/messages/email', {
      template: 'order_shipped',
      userId: 'u1',
      email: 'ada@acme.test',
      props: { order: 'A1' },
    });
    expect(push.status).toBe(404);

    const props = await call('/messages/email', {
      template: 'login_code',
      userId: 'u1',
      email: 'ada@acme.test',
      props: { code: '12' },
    });
    expect(props.status).toBe(400);
    expect(props.body.code).toBe('invalid_props');
    expect(sent).toEqual([]);
  });

  test('refuses a malformed recipient', async () => {
    const { call } = host();
    const cases = [
      // no user, no address
      { template: 'login_code', props: { code: '123456' } },
      { template: 'login_code', userId: 'u1', props: { code: '123456' } },
      { template: 'login_code', visitorId: 'v1', email: 'a@acme.test', props: { code: '1' } },
      { template: 'login_code', userId: '', email: 'a@acme.test', props: { code: '123456' } },
      { template: 'login_code', userId: 'u1', email: 3, props: { code: '123456' } },
      // no template
      { userId: 'u1', email: 'ada@acme.test' },
    ];
    for (const body of cases) {
      const response = await call('/messages/email', body);
      expect({ body, status: response.status }).toEqual({ body, status: 400 });
      expect(response.body.code).toBe('invalid_request');
    }
  });
});

describe('Idempotency-Key', () => {
  const request = {
    template: 'login_code',
    userId: 'u1',
    email: 'ada@acme.test',
    props: { code: '482913' },
  };

  test('a repeated request sends nothing and answers with the first copy', async () => {
    const { call, sent } = host();
    const first = await call('/messages/email', request, { 'Idempotency-Key': 'signin-1' });
    const second = await call('/messages/email', request, { 'Idempotency-Key': 'signin-1' });
    expect(sent).toHaveLength(1);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ ...first.body, replayed: true });
  });

  test('another key, or none, sends again', async () => {
    const { call, sent } = host();
    await call('/messages/email', request, { 'Idempotency-Key': 'a' });
    await call('/messages/email', request, { 'Idempotency-Key': 'b' });
    await call('/messages/email', request);
    await call('/messages/email', request);
    expect(sent).toHaveLength(4);
  });

  test('the same key for another template is refused; each channel keeps its own keys', async () => {
    const { call, sent } = host();
    await call('/messages/email', request, { 'Idempotency-Key': 'k' });
    const reused = await call(
      '/messages/email',
      { template: 'receipt', userId: 'u1', email: 'ada@acme.test' },
      { 'Idempotency-Key': 'k' }
    );
    expect(reused.status).toBe(422);
    expect(reused.body.code).toBe('idempotency_key_reused');
    const push = await call(
      '/messages/push',
      { template: 'order_shipped', userId: 'u1', props: { order: 'A1' } },
      { 'Idempotency-Key': 'k' }
    );
    expect(push.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test('a malformed key is refused', async () => {
    const { call } = host();
    const response = await call('/messages/email', request, { 'Idempotency-Key': 'a#b' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('invalid_idempotency_key');
  });

  test('a passing outage is retried inside the request', async () => {
    let failures = 2;
    const { call, sent } = host(async () => {
      if (failures-- > 0) throw new Error('provider 502');
      return { delivered: true };
    });
    const response = await call('/messages/email', request, { 'Idempotency-Key': 'flaky' });
    expect(response.status).toBe(200);
    expect(response.body.messages).toEqual([{ messageId: expect.any(String), status: 'sent' }]);
    expect(sent).toHaveLength(3);
  });

  test('a copy still being sent answers 409; an outage past the retries answers 503 and a retry sends it', async () => {
    let fail = true;
    const { call, sent } = host(async () => {
      if (fail) throw new Error('provider 502');
      return { delivered: true };
    });
    const failed = await call('/messages/email', request, { 'Idempotency-Key': 'retry-me' });
    expect(failed.status).toBe(503);
    expect(failed.body.code).toBe('provider_unavailable');
    // The first try and its two retries
    expect(sent).toHaveLength(3);
    fail = false;
    const retried = await call('/messages/email', request, { 'Idempotency-Key': 'retry-me' });
    expect(retried.status).toBe(200);
    expect(retried.body.messages).toEqual([{ messageId: expect.any(String), status: 'sent' }]);
    expect(sent).toHaveLength(4);

    // Claimed a moment ago and never settled: another request is sending it
    await database.client.query(
      `UPDATE workflow.message SET delivered_at = NULL, claimed_at = now()
       WHERE idempotency_key = '$transactional:email:retry-me'`
    );
    const busy = await call('/messages/email', request, { 'Idempotency-Key': 'retry-me' });
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('idempotency_key_in_flight');
  });

  test('no answer from the provider answers 503, and the retry sends it again', async () => {
    let answer = false;
    const { call, sent } = host(async () => {
      if (!answer) throw new UnansweredSendError('timed out');
      return { delivered: true };
    });
    const first = await call('/messages/email', request, { 'Idempotency-Key': 'lost' });
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('provider_unavailable');
    answer = true;
    const retried = await call('/messages/email', request, { 'Idempotency-Key': 'lost' });
    expect(retried.body.messages).toEqual([{ messageId: expect.any(String), status: 'sent' }]);
    expect(sent).toHaveLength(4);
  });

  test("a template that says redelivery: 'skip' is sent at most once", async () => {
    const { call, sent } = host(async () => {
      throw new UnansweredSendError('timed out');
    });
    const receipt = { template: 'receipt', userId: 'u1', email: 'ada@acme.test' };
    const first = await call('/messages/email', receipt, { 'Idempotency-Key': 'once' });
    expect(first.status).toBe(200);
    expect(first.body.messages).toEqual([
      { messageId: expect.any(String), status: 'undelivered', reason: 'no_answer' },
    ]);
    await call('/messages/email', receipt, { 'Idempotency-Key': 'once' });
    expect(sent).toHaveLength(1);
  });
});

describe('POST /messages/push', () => {
  const request = { template: 'order_shipped', userId: 'u1', props: { order: 'a1' } };

  test('one copy per device, and a replay goes to the same devices', async () => {
    const { call, sent, store } = host();
    await store.upsertDevice({ subject: 'u1', token: 'tok-ios', platform: 'ios', at: 1 });
    await store.upsertDevice({ subject: 'u1', token: 'tok-android', platform: 'android', at: 2 });
    const first = await call('/messages/push', request, { 'Idempotency-Key': 'ship-A1' });
    expect(first.status).toBe(200);
    expect(first.body.messages).toHaveLength(2);
    // The caller's props, which the renderer parses itself
    expect(sent[0]?.props).toEqual({ order: 'a1' });
    expect(new Set(sent.map((message) => message.recipient))).toEqual(
      new Set(['tok-android', 'tok-ios'])
    );

    await store.upsertDevice({ subject: 'u1', token: 'tok-new', platform: 'ios', at: 3 });
    const again = await call('/messages/push', request, { 'Idempotency-Key': 'ship-A1' });
    expect(again.body).toEqual({ ...first.body, replayed: true });
    expect(sent).toHaveLength(2);
  });

  test('no device: one undelivered copy says so', async () => {
    const { call, sent } = host();
    const response = await call('/messages/push', request);
    expect(response.status).toBe(200);
    expect(response.body.messages).toEqual([
      { messageId: expect.any(String), status: 'undelivered', reason: 'no_device' },
    ]);
    expect(sent).toEqual([]);
  });

  test('a push takes a userId and no email', async () => {
    const { call } = host();
    const email = await call('/messages/push', { ...request, email: 'a@b.test' });
    expect(email.status).toBe(400);
    const { userId: _, ...nobody } = request;
    const anonymous = await call('/messages/push', nobody);
    expect(anonymous.status).toBe(400);
    expect(anonymous.body.code).toBe('invalid_request');
  });
});

import { createElement } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { ApnsPushSender } from '../src/apns';
import { compileConfig, defineConfig } from '../src/config';
import { defineContract } from '../src/contract';
import {
  between,
  contains,
  eq,
  gt,
  inArray,
  notBetween,
  notContains,
  performed,
  segment,
  trigger,
  workflow,
} from '../src/dsl';
import { EmailSender, trackEmail, unsubscribeHeaders } from '../src/email-sender';
import { FcmPushSender } from '../src/fcm';
import { canonicalJSON } from '../src/hash';
import { isScalarOrNull } from '../src/host/batch';
import { serve } from '../src/host/http';
import { checkInFlight } from '../src/inflight';
import { RunStore } from '../src/node/runs';
import { plan } from '../src/plan';
import { reportingObserver } from '../src/reporting/observer';
import { handleTracking } from '../src/reporting/tracking';
import { PostgresJourneyStore } from '../src/store/postgres';
import { emailTemplate } from '../src/templates';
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

describe('B5b-1: DSL condition types for optional fields and non-undefined RHS', () => {
  test('accepts optional/nullable profile and payload fields on range/contains and forbids undefined RHS', () => {
    const contract = defineContract({
      events: {
        purchase: z.strictObject({
          amount: z.number().optional(),
          note: z.string().nullable().optional(),
          meta: z.strictObject({ source: z.string() }).optional(),
        }),
      },
      profile: z.strictObject({
        email: z.string().optional(),
        ltv: z.number().optional(),
        plan: z.enum(['free', 'pro']).optional(),
      }),
    });
    const { events: e, user: u } = contract;

    const c1 = contains(u.email, '@acme.test');
    const c2 = notContains(u.email, '@spam.test');
    const c3 = gt(u.ltv, 100);
    const c4 = between(u.ltv, 10, 500);
    const c5 = notBetween(u.ltv, 0, 5);
    const c6 = eq(u.plan, 'pro');
    const c7 = inArray(u.plan, ['free', 'pro']);
    const c8 = performed(e.purchase, (p) => gt(p.amount, 50));
    const c9 = performed(e.purchase, (p) => contains(p.note, 'vip'));

    // Compile-time checks: undefined RHS and non-scalar refs are rejected
    // @ts-expect-error undefined is not allowed as eq value (use notExists)
    const _badEq = () => eq(u.email, undefined);
    // @ts-expect-error undefined is not allowed in inArray
    const _badIn = () => inArray(u.plan, [undefined]);
    // @ts-expect-error non-scalar object ref is not allowed in eq
    const _badObj = () => performed(e.purchase, (p) => eq(p.meta, { source: 'web' }));
    void _badEq;
    void _badIn;
    void _badObj;

    expect([c1, c2, c3, c4, c5, c6, c7, c8, c9]).toHaveLength(9);
  });
});

describe('B5b-3: checkMessage and checkEmit null handling & ref checks', () => {
  const contract = defineContract({
    events: {
      signup: z.strictObject({}),
      emitted: z.strictObject({
        reason: z.string().nullable(),
        email: z.string().optional(),
      }),
    },
    profile: z.strictObject({
      email: z.string().optional(),
    }),
  });
  const { events: e, user: u } = contract;

  const welcome = emailTemplate({
    id: 'welcome',
    transactional: true,
    from: 'hi@acme.test',
    title: 'Welcome',
    props: z.strictObject({ promoCode: z.string().optional() }),
    subject: 'Hi',
    preview: {},
    component: () => createElement('p', null, 'hi'),
  });

  test('does not throw TypeError when stored IR message prop or emit payload literal is null', () => {
    const flow = workflow({
      id: 'null_literals',
      reentry: { mode: 'never' },
      trigger: trigger.event(e.signup),
    })
      .email(welcome, {})
      .sendEvent(e.emitted, { reason: 'ok' });

    const config = defineConfig({
      contract,
      workflows: [flow],
      templates: { email: { welcome } },
    });
    const bundle = compileConfig(config);
    // Simulate a stored IR whose message prop and emit payload carry null: checkInFlight should
    // report schema errors cleanly instead of crashing with TypeError on `'type' in null`.
    const wfIr = bundle.workflows[0];
    if (wfIr === undefined) throw new Error('expected compiled workflow');
    const msgNode = wfIr.flow[0];
    const emitNode = wfIr.flow[1];
    if (msgNode?.type !== 'message' || emitNode?.type !== 'send_event') {
      throw new Error('expected message and send_event nodes');
    }
    const irWithNulls = {
      ...wfIr,
      flow: [
        { ...msgNode, props: { promoCode: null as never } },
        { ...emitNode, payload: { reason: null as never } },
      ],
    };
    const problems = checkInFlight(
      [
        {
          workflow: 'null_literals',
          contentHash: wfIr.contentHash,
          running: 1,
          ir: irWithNulls,
        },
      ],
      bundle,
      config
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.problem).toContain('refused by the schema');
  });

  test('checkEmit catches unknown strict fields and undeclared u.<path> even when value is a ref', () => {
    const flow = workflow({
      id: 'emit_ref_check',
      reentry: { mode: 'never' },
      trigger: trigger.event(e.signup),
    }).sendEvent(e.emitted, {
      reason: 'ok',
      email: u.email,
    });

    const ir = flow.toIR();
    // Simulate an in-flight IR referencing a removed profile field and an unknown strict event field
    const sendNode = ir.flow[0];
    if (sendNode?.type !== 'send_event') {
      throw new Error('expected send_event node');
    }
    const tampered = {
      ...ir,
      flow: [
        {
          ...sendNode,
          payload: {
            reason: 'ok',
            removedField: { type: 'user_property' as const, path: 'email' },
            email: { type: 'user_property' as const, path: 'deleted_prop' },
          },
        },
      ],
    };

    const config = defineConfig({
      contract,
      workflows: [flow],
    });
    const bundle = compileConfig(config);
    const problems = checkInFlight(
      [{ workflow: 'emit_ref_check', contentHash: ir.contentHash, running: 2, ir: tampered }],
      bundle,
      config
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.problem).toContain("'removedField' is not a field");
    expect(problems[0]?.problem).toContain('u.deleted_prop');
  });
});

describe('B5b-4: plan() reentry & topics diff, and inflight segment expansion', () => {
  test('plan() reports reentry field changes and subscriptions.topics changes', () => {
    const contractA = defineContract({
      events: { go: z.strictObject({}) },
      profile: z.strictObject({}),
      subscriptions: { topics: ['news'] },
    });
    const contractB = defineContract({
      events: { go: z.strictObject({}) },
      profile: z.strictObject({}),
      subscriptions: { topics: ['news', 'offers'] },
    });

    const wfA = workflow({
      id: 'w1',
      reentry: { mode: 'never' },
      trigger: trigger.event(contractA.events.go),
    });
    const wfB = workflow({
      id: 'w1',
      reentry: { mode: 'after_exit', cooldown: '7 days' },
      trigger: trigger.event(contractB.events.go),
    });

    const bundleA = compileConfig(defineConfig({ contract: contractA, workflows: [wfA] }));
    const bundleB = compileConfig(defineConfig({ contract: contractB, workflows: [wfB] }));
    const diff = plan(bundleB, bundleA);

    expect(diff.hasChanges).toBe(true);
    expect(diff.workflows[0]?.status).toBe('changed');
    expect(diff.workflows[0]?.fields).toContain('reentry');
    expect(diff.topics).toEqual([
      { id: 'news', status: 'unchanged' },
      { id: 'offers', status: 'added' },
    ]);

    // Changing only topics still sets hasChanges: true
    const onlyTopicsChanged = compileConfig(
      defineConfig({ contract: contractB, workflows: [wfA] })
    );
    const topicsOnlyDiff = plan(onlyTopicsChanged, bundleA);
    expect(topicsOnlyDiff.hasChanges).toBe(true);
    expect(topicsOnlyDiff.topics).toEqual([
      { id: 'news', status: 'unchanged' },
      { id: 'offers', status: 'added' },
    ]);
  });

  test('checkInFlight expands awaited events inside segment conditions', () => {
    const oldContract = defineContract({
      events: { go: z.strictObject({}), bought: z.strictObject({}) },
      profile: z.strictObject({}),
    });
    const newContract = defineContract({
      events: { go: z.strictObject({}) },
      profile: z.strictObject({}),
    });
    const buyers = segment({ id: 'buyers', condition: performed(oldContract.events.bought) });
    const wf = workflow({
      id: 'wait_seg',
      reentry: { mode: 'never' },
      trigger: trigger.event(oldContract.events.go),
    }).waitUntil(buyers, { timeout: '1 day' });

    const oldBundle = compileConfig(
      defineConfig({ contract: oldContract, workflows: [wf], segments: [buyers] })
    );
    const newConfig = defineConfig({
      contract: newContract,
      workflows: [],
      segments: [buyers],
    });
    const newBundle = compileConfig(newConfig);

    const pinnedIr = oldBundle.workflows[0];
    if (pinnedIr === undefined) throw new Error('expected compiled workflow');
    const problems = checkInFlight(
      [
        {
          workflow: 'wait_seg',
          contentHash: pinnedIr.contentHash,
          running: 3,
          ir: pinnedIr,
        },
      ],
      newBundle,
      newConfig
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.problem).toContain("via segment 'buyers'");
    expect(problems[0]?.problem).toContain("waits for 'bought'");
  });
});

describe('B5c: tracking, email-sender, http decoding, batch finiteness, schema guard', () => {
  test('B5c-1: handleTracking handles trailing slash on /t/u/<uuid>/ and rejects extra segments or bad positions', async () => {
    const reporting = database.store.reporting;
    const id = await reporting.recordMessage({
      idempotencyKey: 'inst-unsub:0',
      workflow: 'w1',
      instanceId: 'inst-unsub',
      nodeId: '0',
      template: 'newsletter',
      channel: 'email',
      subject: 'u1',
      topic: 'news',
      sentAt: Date.now(),
    });

    // Trailing slash on /t/u/<uuid>/ renders unsubscribe confirmation instead of 404 click
    const res = await handleTracking(
      new Request(`https://w.test/t/u/${id}/`, { method: 'GET' }),
      reporting
    );
    expect(res?.status).toBe(200);

    // Extra segments and malformed positions are refused (undefined -> 404)
    expect(
      await handleTracking(new Request(`https://w.test/t/o/${id}/extra`), reporting)
    ).toBeUndefined();
    expect(
      await handleTracking(new Request(`https://w.test/t/l/${id}/0/extra`), reporting)
    ).toBeUndefined();
    expect(
      await handleTracking(new Request(`https://w.test/t/l/${id}/abc`), reporting)
    ).toBeUndefined();
    expect(
      await handleTracking(new Request(`https://w.test/t/l/${id}/-1`), reporting)
    ).toBeUndefined();
  });

  test('B5c-2: trackEmail avoids $& expansion & escapes single quotes; unsubscribeHeaders rejects unsafe chars', () => {
    const html = "<BODY><a href='https://acme.test/x'>Go</a></BODY>";
    const tracked = trackEmail(html, {
      link: () => "https://t.test/l/1/0?q='hi'",
      pixel: 'https://t.test/o/1?x=$&',
    });
    expect(tracked).toContain("href='https://t.test/l/1/0?q=&#x27;hi&#x27;'");
    expect(tracked).toContain('src="https://t.test/o/1?x=$&amp;"');
    expect(tracked).toMatch(/<img [^>]+><\/BODY>$/);

    expect(
      unsubscribeHeaders('https://acme.test/unsub\r\nBcc: evil@x.test', undefined)
    ).toBeUndefined();
    expect(unsubscribeHeaders('https://acme.test/unsub>evil', undefined)).toBeUndefined();
    expect(unsubscribeHeaders('https://acme.test/unsub', 'https://t.test/u/1>bad')).toEqual({
      'List-Unsubscribe': '<https://acme.test/unsub>',
    });
  });

  test('B5c-3: http routes return 400 on malformed percent-encoding and decode /preview/:id', async () => {
    const env = { JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' as const };
    const preview = {
      has: (key: string) => key === 'welcome:v1',
      render: async () => ({
        subject: 'Hi',
        html: '<p>ok</p>',
        from: { email: 'hi@acme.test' },
        topic: null,
      }),
    };

    const badSub = await serve(new Request('https://w.test/subscriptions/%ZZ'), {
      env,
      store: database.store,
    });
    expect(badSub.status).toBe(400);

    const badMsg = await serve(new Request('https://w.test/subscriptions/by-message/%ZZ'), {
      env,
      store: database.store,
    });
    expect(badMsg.status).toBe(400);

    const badPreview = await serve(new Request('https://w.test/preview/%ZZ'), {
      env,
      store: database.store,
      host: { preview },
    });
    expect(badPreview.status).toBe(400);

    const okPreview = await serve(new Request('https://w.test/preview/welcome%3Av1'), {
      env,
      store: database.store,
      host: { preview },
    });
    expect(okPreview.status).toBe(200);
    expect(await okPreview.text()).toBe('<p>ok</p>');
  });

  test('B5c-4: isScalarOrNull rejects NaN and Infinity', () => {
    expect(isScalarOrNull(0)).toBe(true);
    expect(isScalarOrNull(null)).toBe(true);
    expect(isScalarOrNull(Number.NaN)).toBe(false);
    expect(isScalarOrNull(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isScalarOrNull(Number.NEGATIVE_INFINITY)).toBe(false);
  });

  test('B5c-5: PostgresJourneyStore and RunStore reject invalid SQL schema identifiers', () => {
    expect(
      () => new PostgresJourneyStore(database.client, { schema: 'workflow"; DROP TABLE x; --' })
    ).toThrow(/invalid Postgres schema name/);
    expect(() => new RunStore(database.client, 'bad-schema')).toThrow(
      /invalid Postgres schema name/
    );
  });
});

describe('B5d-2 & providerMessageId storage', () => {
  test('B5d-2: canonicalJSON omits undefined-valued keys just like JSON.stringify', () => {
    const withUndefined = { b: 1, a: undefined, nested: { y: undefined, x: 2 } };
    const clean = { b: 1, nested: { x: 2 } };
    expect(canonicalJSON(withUndefined)).toBe(canonicalJSON(clean));
    expect(JSON.parse(canonicalJSON(withUndefined))).toEqual(clean);
  });

  test('persists providerMessageId in workflow.message for Email, APNs, and FCM senders', async () => {
    const observer = reportingObserver(database.store.reporting, 'https://w.test');

    // 1. EmailSender propagates providerMessageId from EmailTransport
    const emailCopy = {
      workflow: 'w1',
      instanceId: 'inst-1',
      nodeId: '0',
      channel: 'email' as const,
      template: 'welcome',
      props: {},
      subject: 'u1',
      recipient: 'ada@acme.test',
      idempotencyKey: 'inst-1:0',
    };
    const emailTracking = await observer.messagePrepared?.(emailCopy);
    await observer.messageClaimed?.(emailCopy);
    const emailSender = new EmailSender({
      render: async () => ({
        subject: 'Hi',
        html: '<p>Hi</p>',
        from: { email: 'hi@acme.test' },
        topic: null,
      }),
      transport: {
        send: async () => ({ providerMessageId: 'ses-msg-123' }),
      },
    });
    const emailRes = await emailSender.send({ ...emailCopy, tracking: emailTracking });
    expect(emailRes).toEqual({ delivered: true, providerMessageId: 'ses-msg-123' });
    await observer.messageSent?.(emailCopy, emailRes ?? { delivered: true });

    // 2. ApnsPushSender returns apns-id header
    const apnsCopy = {
      workflow: 'w1',
      instanceId: 'inst-1',
      nodeId: '1',
      channel: 'push' as const,
      template: 'nudge',
      props: {},
      subject: 'u1',
      recipient: 'aabbccdd',
      device: { token: 'aabbccdd', platform: 'ios' as const },
      idempotencyKey: 'inst-1:1',
    };
    await observer.messagePrepared?.(apnsCopy);
    await observer.messageClaimed?.(apnsCopy);
    const apnsSender = new ApnsPushSender({
      credentials: { token: async () => 'jwt', invalidate: () => {} } as never,
      topic: 'io.acme.app',
      environment: 'sandbox',
      render: async () => ({ title: 'Hi', body: 'Body' }),
      fetch: async () => new Response(null, { status: 200, headers: { 'apns-id': 'apns-uuid-9' } }),
    });
    const apnsRes = await apnsSender.send(apnsCopy);
    expect(apnsRes).toEqual({ delivered: true, providerMessageId: 'apns-uuid-9' });
    await observer.messageSent?.(apnsCopy, apnsRes ?? { delivered: true });

    // 3. FcmPushSender returns message name from JSON response
    const fcmCopy = {
      workflow: 'w1',
      instanceId: 'inst-1',
      nodeId: '2',
      channel: 'push' as const,
      template: 'nudge',
      props: {},
      subject: 'u1',
      recipient: 'fcm-tok',
      device: { token: 'fcm-tok', platform: 'android' as const },
      idempotencyKey: 'inst-1:2',
    };
    await observer.messagePrepared?.(fcmCopy);
    await observer.messageClaimed?.(fcmCopy);
    const fcmSender = new FcmPushSender({
      credentials: {
        projectId: 'proj-1',
        token: async () => 'access-tok',
        invalidate: () => {},
      } as never,
      render: async () => ({ title: 'Hi', body: 'Body' }),
      fetch: async () =>
        new Response(JSON.stringify({ name: 'projects/proj-1/messages/999' }), { status: 200 }),
    });
    const fcmRes = await fcmSender.send(fcmCopy);
    expect(fcmRes).toEqual({
      delivered: true,
      providerMessageId: 'projects/proj-1/messages/999',
    });
    await observer.messageSent?.(fcmCopy, fcmRes ?? { delivered: true });

    const rows = await database.pg.query<{
      idempotency_key: string;
      provider_message_id: string | null;
    }>(
      `SELECT idempotency_key, provider_message_id FROM workflow.message ORDER BY idempotency_key`
    );
    expect(rows.rows).toEqual([
      { idempotency_key: 'inst-1:0', provider_message_id: 'ses-msg-123' },
      { idempotency_key: 'inst-1:1', provider_message_id: 'apns-uuid-9' },
      { idempotency_key: 'inst-1:2', provider_message_id: 'projects/proj-1/messages/999' },
    ]);
  });
});

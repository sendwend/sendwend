import { webcrypto } from 'node:crypto';
import { createElement } from 'react';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  EnvValidationError as AwsEnvValidationError,
  journeyLambda,
  emailTransport as sesEmailTransport,
  sqsQueue,
} from '../src/aws/index';
import {
  emailTransport as cloudflareEmailTransport,
  cloudflareQueue,
  journeyWorker,
} from '../src/cloudflare/index';
import { assertPushConfig, compileConfig, defineConfig } from '../src/config';
import { defineContract } from '../src/contract';
import { action, performed, trigger, workflow } from '../src/dsl';
import { envSchemaFor, requiredEnv, validateConfigEnv } from '../src/env';
import { createJourneyHost } from '../src/host/journey-host';
import { journeyNode } from '../src/node/index';
import { postgresJsPool } from '../src/postgres-js';
import type { SqlClientLike } from '../src/store/sql';
import { emailTemplate, escapeDiscord, escapeSlack, pushTemplate } from '../src/templates';
import { createSimulator } from '../src/testing';
import { DiscordWebhookSender } from '../src/webhooks';
import { FakeJourney } from './fake-cloudflare';

async function makeValidP8Base64(): Promise<string> {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const pkcs8 = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${pkcs8.toString('base64')}\n-----END PRIVATE KEY-----\n`;
  return Buffer.from(pem).toString('base64');
}

function makeValidFcmBase64(): string {
  return Buffer.from(
    JSON.stringify({
      project_id: 'demo-proj',
      client_email: 'sa@demo-proj.iam.gserviceaccount.com',
      private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
    })
  ).toString('base64');
}

describe('S2b: webhook escaping and Discord allowed_mentions default', () => {
  test('escapeSlack escapes &, <, >', () => {
    expect(escapeSlack('A & B <@U123> > <!channel>')).toBe(
      'A &amp; B &lt;@U123&gt; &gt; &lt;!channel&gt;'
    );
  });

  test('escapeDiscord breaks @everyone/@here/mentions and markdown', () => {
    const escaped = escapeDiscord('hi @everyone <@123> *bold* _it_ `code`');
    expect(escaped).not.toContain('@everyone');
    expect(escaped).toContain('@\u200beveryone');
    expect(escaped).toContain('\\*bold\\*');
    expect(escaped).toContain('\\_it\\_');
    expect(escaped).toContain('\\`code\\`');
  });

  test('DiscordWebhookSender defaults allowed_mentions: { parse: [] } unless overridden', async () => {
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      bodies.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      return new Response(null, { status: 204 });
    };

    const senderDefault = new DiscordWebhookSender({
      render: () => ({ url: 'https://discord.com/api/webhooks/1/a', content: { content: 'hi' } }),
      fetch: fetchImpl,
    });
    const senderExplicit = new DiscordWebhookSender({
      render: () => ({
        url: 'https://discord.com/api/webhooks/1/a',
        content: { content: 'hi', allowed_mentions: { users: ['123'] } },
      }),
      fetch: fetchImpl,
    });
    const msg = {
      workflow: 'w',
      instanceId: 'i1',
      nodeId: 'n1',
      channel: 'discord' as const,
      template: 't',
      props: {},
      subject: 'u1',
      idempotencyKey: 'i1:n1',
    };

    await senderDefault.send(msg);
    await senderExplicit.send(msg);
    expect(bodies[0]).toEqual({ content: 'hi', allowed_mentions: { parse: [] } });
    expect(bodies[1]).toEqual({ content: 'hi', allowed_mentions: { users: ['123'] } });
  });
});

describe('S2c: push config grouping and typed EventRef openedEvent', () => {
  const contract = defineContract({
    events: {
      push_opened: z.strictObject({ message_id: z.string() }),
      other: z.strictObject({}),
    },
    profile: z.strictObject({}),
  });
  const e = contract.events;

  test('accepts push: { apns, fcm, web } with EventRef openedEvent', () => {
    const cfg = defineConfig({
      contract,
      workflows: [],
      push: {
        apns: { topic: 'io.acme.app', keyId: 'KEY1234567', teamId: 'TEAM123456' },
        fcm: { androidChannelId: 'default' },
        web: { subject: 'mailto:ops@acme.test', openedEvent: e.push_opened },
      },
    });
    expect(() => assertPushConfig(cfg)).not.toThrow();
    expect(() => compileConfig(cfg)).not.toThrow();
  });

  test('rejects removed top-level apns/fcm/webPush with clear migration error', () => {
    const legacy = {
      kind: 'journey-config' as const,
      workflows: [],
      apns: { topic: 't', keyId: 'k', teamId: 't' },
    } as never;
    expect(() => assertPushConfig(legacy)).toThrow(/moved under `push: \{ apns, fcm, web \}`/);
    expect(() => compileConfig(legacy)).toThrow(/moved under `push: \{ apns, fcm, web \}`/);
  });

  test('rejects plain string openedEvent and undeclared EventRef', () => {
    const plainString = defineConfig({
      contract,
      workflows: [],
      push: { web: { subject: 'mailto:ops@acme.test', openedEvent: 'push_opened' as never } },
    });
    expect(() => assertPushConfig(plainString)).toThrow(/must be an event reference/);

    const undeclared = defineConfig({
      contract,
      workflows: [],
      push: {
        web: {
          subject: 'mailto:ops@acme.test',
          openedEvent: { type: 'event_ref', name: 'not_in_contract' } as never,
        },
      },
    });
    expect(() => assertPushConfig(undeclared)).toThrow(/not declared in the contract/);
  });
});

describe('S3: built-in startup env validation (development & production)', () => {
  const pushConfig = defineConfig({
    workflows: [],
    push: {
      apns: { topic: 'io.acme.app', keyId: 'KEY1234567', teamId: 'TEAM123456' },
      fcm: {},
      web: { subject: 'mailto:ops@acme.test' },
    },
  });

  test('requiredEnv lists channel secrets + API_TOKEN in production, omits API_TOKEN in development', () => {
    const prod = requiredEnv(pushConfig, { mode: 'production' }).map((v) => v.name);
    expect(prod).toEqual([
      'API_TOKEN',
      'APNS_PRIVATE_KEY_BASE64',
      'GOOGLE_APPLICATION_CREDENTIALS_BASE64',
      'VAPID_PUBLIC_KEY',
      'VAPID_PRIVATE_KEY',
    ]);
    const dev = requiredEnv(pushConfig, { mode: 'development' }).map((v) => v.name);
    expect(dev).not.toContain('API_TOKEN');
    expect(dev).toContain('APNS_PRIVATE_KEY_BASE64');
  });

  test('validateConfigEnv enforces configured channels strictly in development too', async () => {
    const badIssues = validateConfigEnv(pushConfig, {
      ENVIRONMENT: 'development',
      WORKFLOW_ORIGIN: 'not-a-url',
      API_TOKEN: '   ',
      APNS_PRIVATE_KEY_BASE64: Buffer.from('not-a-pem').toString('base64'),
      GOOGLE_APPLICATION_CREDENTIALS_BASE64: 'not-base64-json',
    });
    expect(badIssues.some((i) => i.startsWith('API_TOKEN:'))).toBe(true);
    expect(badIssues.some((i) => i.startsWith('WORKFLOW_ORIGIN:'))).toBe(true);
    expect(badIssues.some((i) => i.startsWith('APNS_PRIVATE_KEY_BASE64:'))).toBe(true);
    expect(badIssues.some((i) => i.startsWith('GOOGLE_APPLICATION_CREDENTIALS_BASE64:'))).toBe(
      true
    );
    expect(badIssues.some((i) => i.startsWith('VAPID_PUBLIC_KEY:'))).toBe(true);
    expect(badIssues.some((i) => i.startsWith('VAPID_PRIVATE_KEY:'))).toBe(true);

    const goodIssues = validateConfigEnv(pushConfig, {
      ENVIRONMENT: 'development',
      WORKFLOW_ORIGIN: 'https://wf.acme.test',
      APNS_PRIVATE_KEY_BASE64: await makeValidP8Base64(),
      GOOGLE_APPLICATION_CREDENTIALS_BASE64: makeValidFcmBase64(),
      VAPID_PUBLIC_KEY: 'pub',
      VAPID_PRIVATE_KEY: 'priv',
    });
    expect(goodIssues).toEqual([]);
  });

  test('journeyWorker fails fast on first request when push secrets are missing in development', async () => {
    const worker = journeyWorker({
      config: pushConfig,
      store: () => {
        throw new Error('store should not open before env validation');
      },
    });
    const res = await worker.fetch(new Request('http://worker/health'), {
      JOURNEY: new FakeJourney(),
      ENVIRONMENT: 'development',
    });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('APNS_PRIVATE_KEY_BASE64');
    expect(body.error).toContain('GOOGLE_APPLICATION_CREDENTIALS_BASE64');
    expect(body.error).toContain('VAPID_PUBLIC_KEY');
  });

  test('envSchemaFor generates a zod object schema with required channel vars', () => {
    const schema = envSchemaFor(pushConfig, { mode: 'production' });
    const shape = schema._zod.def.shape;
    expect(Object.keys(shape)).toEqual(
      expect.arrayContaining([
        'API_TOKEN',
        'APNS_PRIVATE_KEY_BASE64',
        'GOOGLE_APPLICATION_CREDENTIALS_BASE64',
        'VAPID_PUBLIC_KEY',
        'VAPID_PRIVATE_KEY',
      ])
    );
  });
});

describe('S4a / S4b: adapter re-exports, handler, unified envSchema/env, postgresJsPool', () => {
  test('subpaths export platform transports & queue helpers', () => {
    expect(typeof cloudflareEmailTransport).toBe('function');
    expect(typeof cloudflareQueue).toBe('function');
    expect(typeof sesEmailTransport).toBe('function');
    expect(typeof sqsQueue).toBe('function');
  });

  test('journeyWorker exposes handler with { fetch, scheduled, queue }', () => {
    const worker = journeyWorker({
      config: defineConfig({ workflows: [] }),
      store: () => ({}) as never,
    });
    expect(worker.handler.fetch).toBe(worker.fetch);
    expect(worker.handler.scheduled).toBe(worker.scheduled);
    expect(worker.handler.queue).toBe(worker.queue);
  });

  test('journeyLambda validates envSchema at creation and makes env optional', () => {
    const schema = z.object({ MY_CUSTOM_SECRET: z.string().min(1) });
    expect(() =>
      journeyLambda({
        config: defineConfig({ workflows: [] }),
        env: { ENVIRONMENT: 'development' } as never,
        envSchema: schema,
        store: () => ({}) as never,
      })
    ).toThrow(AwsEnvValidationError);

    expect(() =>
      journeyLambda({
        config: defineConfig({ workflows: [] }),
        env: { ENVIRONMENT: 'development', MY_CUSTOM_SECRET: 'ok' } as never,
        envSchema: schema,
        store: () => ({}) as never,
      })
    ).not.toThrow();
  });

  test('journeyNode accepts env + envSchema and postgresJsPool exposes SqlClientLike + close', async () => {
    const fakeSql: SqlClientLike = {
      query: async () => [],
      transaction: async <T>(fn: (tx: SqlClientLike) => Promise<T>) => fn(fakeSql),
    };
    const schema = z.object({ EXTRA_KEY: z.string().min(1) });
    expect(() =>
      journeyNode({
        config: defineConfig({ workflows: [] }),
        sql: fakeSql,
        env: { ENVIRONMENT: 'development' },
        envSchema: schema,
      })
    ).toThrow(/EXTRA_KEY/);

    const host = createJourneyHost({
      config: defineConfig({ workflows: [] }),
      store: () => ({}) as never,
      envSchema: schema,
    });
    expect(() => host.checkEnv({ JOURNEY: new FakeJourney(), ENVIRONMENT: 'development' })).toThrow(
      /EXTRA_KEY/
    );

    const pool = postgresJsPool('postgres://user:pass@127.0.0.1:5432/db', { max: 4 });
    expect(typeof pool.query).toBe('function');
    expect(typeof pool.transaction).toBe('function');
    expect(typeof pool.close).toBe('function');
    await pool.close();
  });
});

/*
 * The simulator answers conditions with an in-process PGlite, which boots on the first one: a
 * couple of seconds, more on a loaded CI runner, and whichever test runs first pays for it.
 */
describe('S7: sendwend/testing createSimulator', { timeout: 30_000 }, () => {
  const contract = defineContract({
    events: {
      signup: z.strictObject({ plan: z.string() }),
      activated: z.strictObject({}),
      converted: z.strictObject({ value: z.number() }),
    },
    profile: z.strictObject({
      email: z.email().optional(),
      name: z.string(),
    }),
    subscriptions: { topics: ['marketing'] as const },
  });
  const e = contract.events;
  const u = contract.user;

  const emails = {
    welcome: emailTemplate({
      id: 'welcome',
      topic: 'marketing',
      from: 'hi@acme.test',
      title: 'Welcome',
      props: z.strictObject({ name: z.string() }),
      subject: 'Hi there',
      preview: { name: 'Ada' },
      component: ({ name }) => createElement('p', null, name),
    }),
    nudge: emailTemplate({
      id: 'nudge',
      topic: 'marketing',
      from: 'hi@acme.test',
      title: 'Nudge',
      props: z.strictObject({ variant: z.string() }),
      subject: 'Nudge',
      preview: { variant: 'A' },
      component: ({ variant }) => createElement('p', null, variant),
    }),
  };

  const pushes = {
    ping: pushTemplate({
      id: 'ping',
      transactional: true,
      title: 'Ping',
      props: z.strictObject({}),
      preview: {},
      content: () => ({ title: 'Ping', body: 'Hello' }),
    }),
  };

  const ran: string[] = [];
  const logAction = action<{ label: string }>('log_step', ({ label }) => {
    ran.push(label);
  });

  const onboarding = workflow({
    id: 'onboarding',
    reentry: { mode: 'never' },
    trigger: trigger.event(e.signup),
    goal: { condition: performed(e.converted), within: '7 days' },
  })
    .email(emails.welcome, { name: u.name })
    .delay('1 day')
    .waitUntil(performed(e.activated), {
      timeout: '2 days',
      onTimeout: (b) =>
        b
          .cohort(
            {
              control: { weight: 50, flow: (c) => c.email(emails.nudge, { variant: 'A' }) },
              treatment: { weight: 50, flow: (c) => c.email(emails.nudge, { variant: 'B' }) },
            },
            { key: 'nudge_ab' }
          )
          .run(logAction, { label: 'timed_out' }),
    })
    .push(pushes.ping, {});

  const config = defineConfig({
    contract,
    workflows: [onboarding],
    actions: [logAction],
    templates: { email: emails, push: pushes },
    email: { unsubscribeUrl: 'https://acme.test/unsub' },
  });

  test('simulates virtual clock, cohort selection, actions, suppressions, and goal conversion', async () => {
    ran.length = 0;
    const sim = createSimulator(config);
    const treatmentUser = sim.userInCohort('onboarding', 'nudge_ab', 'treatment');
    const controlUser = sim.userInCohort('onboarding', 'nudge_ab', 'control');
    expect(treatmentUser).not.toBe(controlUser);

    const startAt = Date.UTC(2026, 5, 1, 10, 0, 0);
    const result = await sim.run('onboarding', {
      userId: treatmentUser,
      startAt,
      profile: { email: 'ada@acme.test', name: 'Ada' },
      devices: [{ token: 'ios-1', platform: 'ios' }],
      trigger: { event: e.signup, payload: { plan: 'pro' } },
      timeline: [{ kind: 'event', event: e.converted, payload: { value: 99 }, after: '4 days' }],
    });

    expect(result.outcome.status).toBe('goal');
    expect(result.outcome.convertedAt).toBe(startAt + 4 * 86_400_000);
    expect(result.sent.map((m) => [m.channel, m.template, m.props])).toEqual([
      ['email', 'welcome', { name: 'Ada' }],
      ['email', 'nudge', { variant: 'B' }],
      ['push', 'ping', {}],
    ]);
    expect(ran).toEqual(['timed_out']);
  });

  test('wakes waitUntil early when event arrives before timeout and respects suppressions', async () => {
    const sim = createSimulator(config);
    const startAt = Date.UTC(2026, 5, 1, 10, 0, 0);
    const result = await sim.run('onboarding', {
      startAt,
      profile: { email: 'ada@acme.test', name: 'Ada' },
      devices: [{ token: 'ios-1', platform: 'ios' }],
      suppressions: { email: ['marketing'] },
      trigger: { event: e.signup, payload: { plan: 'free' } },
      timeline: [{ kind: 'event', event: e.activated, after: '30 hours' }],
    });

    // Marketing emails suppressed; push sent immediately after activation wake at 30h
    expect(result.sent.map((m) => m.template)).toEqual(['ping']);
    expect(result.sent[0].sentAt).toBe(startAt + 30 * 3_600_000);
    expect(result.outcome.status).toBe('completed');
    // Tail waited until goal window closed at 7 days
    expect(result.finalNow).toBe(startAt + 7 * 86_400_000);
  });

  test('validates timeline events against contract', async () => {
    const sim = createSimulator(config);
    await expect(
      sim.run('onboarding', {
        profile: { email: 'ada@acme.test', name: 'Ada' },
        trigger: { event: e.signup, payload: { plan: 'free' } },
        timeline: [
          { kind: 'event', event: e.converted, payload: { value: 'bad' }, after: '1 day' },
        ],
      })
    ).rejects.toThrow(/converted|value/i);
  });

  test('traces the path and takes the decisions it is told to', async () => {
    ran.length = 0;
    const sim = createSimulator(config, { mockActions: true });
    const startAt = Date.UTC(2026, 5, 1, 10, 0, 0);
    const scenario = {
      startAt,
      profile: { email: 'ada@acme.test', name: 'Ada' },
      trigger: { event: e.signup, payload: { plan: 'free' } },
    };
    const ir = sim.ir('onboarding');
    const waitId = ir.flow[2]?.id;

    /* Nothing happens: the wait times out, the cohort's hash picks an arm, the action is recorded. */
    const natural = await sim.run('onboarding', scenario);
    const kinds = natural.trace.map((entry) => entry.kind);
    expect(kinds[0]).toBe('entered');
    expect(natural.trace).toContainEqual(
      expect.objectContaining({ kind: 'decision', nodeId: waitId, value: false, forced: false })
    );
    expect(natural.trace).toContainEqual(
      expect.objectContaining({ kind: 'action', action: 'log_step', mocked: true })
    );
    expect(natural.trace).toContainEqual(
      expect.objectContaining({ kind: 'skipped', template: 'ping', reason: 'no_device' })
    );
    expect(ran).toEqual([]);

    /* Forced: the wait is met at once, so the timeout arm is never reached. */
    const met = await sim.run('onboarding', { ...scenario, overrides: { [waitId]: true } });
    expect(met.trace).toContainEqual(
      expect.objectContaining({ kind: 'decision', nodeId: waitId, value: true, forced: true })
    );
    expect(met.sent.map((m) => m.template)).toEqual(['welcome']);

    /* Forced: the cohort puts the user in the arm named, whatever the hash says. */
    const cohortId = `${waitId}.t.0`;
    for (const arm of ['control', 'treatment']) {
      const run = await sim.run('onboarding', { ...scenario, overrides: { [cohortId]: arm } });
      expect(run.trace).toContainEqual(
        expect.objectContaining({ kind: 'decision', nodeId: cohortId, value: arm, forced: true })
      );
      expect(run.sent.find((m) => m.template === 'nudge')?.props).toEqual({
        variant: arm === 'control' ? 'A' : 'B',
      });
    }
  });
});

import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type JourneyConfigDefinition,
  defineConfig,
  discordTemplate,
  pushTemplate,
  slackTemplate,
} from 'sendwend';
import { describe, expect, test } from 'vitest';
import * as z from 'zod/mini';
import type { SenderFactory } from '../src/server/test-send-deliver';
import {
  findDevices,
  loadVapidKeys,
  parseDevicesRequest,
  parsePushRequest,
  pushStatus,
  sendTestPush,
} from '../src/server/test-send-push';
import {
  isWebhookUrl,
  parseWebhookRequest,
  sendTestWebhook,
  webhookStatus,
} from '../src/server/test-send-webhook';

/* Test sends to Slack, Discord and a device: where they go, and what they refuse. */

const churn = slackTemplate({
  id: 'churn',
  title: 'Churn',
  props: z.strictObject({ plan: z.string() }),
  preview: { plan: 'pro' },
  webhook: (env: { WEBHOOK_SLACK_CS?: string }) => env.WEBHOOK_SLACK_CS,
  content: ({ plan }) => ({ text: `A ${plan} subscriber left` }),
});
const joined = discordTemplate({
  id: 'joined',
  title: 'Joined',
  props: z.strictObject({}),
  preview: {},
  /* Throws where the variable is missing, as a project's own check may. */
  webhook: (env: { WEBHOOK_DISCORD: string }) => new URL(env.WEBHOOK_DISCORD).href,
  content: () => ({ content: 'Someone joined' }),
});
const nudge = pushTemplate({
  id: 'nudge',
  transactional: true,
  title: 'Nudge',
  props: z.strictObject({ name: z.string() }),
  preview: { name: 'Ada' },
  content: ({ name }) => ({ title: `Hi ${name}`, body: 'Start a doc' }),
});

const configWith = (push?: JourneyConfigDefinition['push']) =>
  defineConfig({
    workflows: [],
    templates: { slack: { churn }, discord: { joined }, push: { nudge } },
    ...(push === undefined ? {} : { push }),
  });
const config = configWith();
const SLACK = 'https://hooks.slack.com/services/T0/B0/secret';
const DISCORD = 'https://discord.com/api/webhooks/123/secret';
const keys = { publicKey: 'studio-public', privateKey: 'studio-private' };
const vapid = () => Promise.resolve(keys);

type Sender = ReturnType<SenderFactory>;
/** The config, environment and message a real sender would get, and an answer for it. */
function capture(answer: () => ReturnType<Sender['send']> = () => Promise.resolve(undefined)) {
  const calls: { config: Parameters<SenderFactory>[0]; env: Parameters<SenderFactory>[1] }[] = [];
  const messages: Parameters<Sender['send']>[0][] = [];
  const senders: SenderFactory = (config, env) => {
    calls.push({ config, env });
    return {
      send: (message) => {
        messages.push(message);
        return answer();
      },
    };
  };
  return { calls, messages, senders };
}

describe('Slack and Discord', () => {
  test('the page learns which variable holds the webhook, never its URL', () => {
    const set = webhookStatus('slack', config, 'churn', { WEBHOOK_SLACK_CS: SLACK });
    expect(set).toEqual({
      state: 'ready',
      variables: ['WEBHOOK_SLACK_CS'],
      id: expect.stringMatching(/^[0-9a-f]{16}$/) as string,
    });
    expect(webhookStatus('slack', config, 'churn', {})).toEqual({
      state: 'missing',
      variables: ['WEBHOOK_SLACK_CS'],
    });
    expect(webhookStatus('discord', config, 'joined', {})).toEqual({
      state: 'missing',
      variables: ['WEBHOOK_DISCORD'],
    });
  });

  test('names the variable in use, and reads them as a test, not as production', () => {
    const chosen = slackTemplate({
      id: 'chosen',
      title: 'Chosen',
      props: z.strictObject({}),
      preview: {},
      webhook: (env: Record<string, string | undefined>) =>
        env.ENVIRONMENT === 'development' ? (env.TEAM ?? env.TEST) : env.LIVE,
      content: () => ({ text: 'Hi' }),
    });
    const project = defineConfig({ workflows: [], templates: { slack: { chosen } } });
    const env = { TEST: SLACK, LIVE: `${SLACK}-live` };
    expect(webhookStatus('slack', project, 'chosen', env)).toMatchObject({
      state: 'ready',
      variables: ['TEST'],
    });
  });

  test('a webhook set to what is not a URL is said so, by name, never by its value', async () => {
    const env = {
      WEBHOOK_SLACK_CS: 'hooks.slack.com/services/T0/B0/secret',
      WEBHOOK_DISCORD: 'secret',
    };
    for (const [channel, key, name] of [
      ['slack', 'churn', 'WEBHOOK_SLACK_CS'],
      /* This one's webhook() throws on it. */
      ['discord', 'joined', 'WEBHOOK_DISCORD'],
    ] as const) {
      expect(webhookStatus(channel, config, key, env)).toEqual({
        state: 'invalid',
        variables: [name],
      });
      await expect(
        sendTestWebhook({ channel, config, request: { key }, env })
      ).rejects.toMatchObject({
        status: 412,
        message: `the template's webhook is not a valid URL: ${name}`,
      });
    }
  });

  test('one that could not be read names all it looked at', () => {
    const checked = slackTemplate({
      id: 'checked',
      title: 'Checked',
      props: z.strictObject({}),
      preview: {},
      webhook: (env: Record<string, string | undefined>) =>
        new URL((env.ENVIRONMENT === 'production' ? env.LIVE : (env.OVER ?? env.TEAM)) ?? '').href,
      content: () => ({ text: 'Hi' }),
    });
    const project = defineConfig({ workflows: [], templates: { slack: { checked } } });
    const status = (env: Record<string, string>) => webhookStatus('slack', project, 'checked', env);
    /* The override is optional: naming it alone would point away from the one that is wrong. */
    expect(status({ TEAM: 'hooks.slack.com/x' })).toEqual({
      state: 'failed',
      variables: ['OVER', 'TEAM'],
    });
    expect(status({ OVER: 'hooks.slack.com/x' })).toEqual({
      state: 'invalid',
      variables: ['OVER'],
    });
    expect(status({})).toEqual({ state: 'missing', variables: ['OVER', 'TEAM'] });
  });

  test('names ENVIRONMENT when that alone leaves no webhook, and says when webhook() threw', async () => {
    const withWebhook = (
      webhook: (env: Record<string, string | undefined>) => string | undefined
    ) =>
      defineConfig({
        workflows: [],
        templates: {
          slack: {
            live: slackTemplate({
              id: 'live',
              title: 'Live',
              props: z.strictObject({}),
              preview: {},
              webhook,
              content: () => ({ text: 'Hi' }),
            }),
          },
        },
      });
    const env = { LIVE: SLACK };
    const liveOnly = withWebhook((all) =>
      all.ENVIRONMENT === 'production' ? all.LIVE : undefined
    );
    const byName = withWebhook((all) => ({ production: all.LIVE })[all.ENVIRONMENT ?? '']);
    for (const project of [liveOnly, byName]) {
      expect(webhookStatus('slack', project, 'live', env)).toEqual({
        state: 'missing',
        variables: ['ENVIRONMENT'],
      });
    }
    const broken = withWebhook(() => {
      throw new Error('bug');
    });
    expect(webhookStatus('slack', broken, 'live', env)).toEqual({ state: 'failed', variables: [] });
    await expect(
      sendTestWebhook({ channel: 'slack', config: broken, request: { key: 'live' }, env })
    ).rejects.toMatchObject({
      status: 412,
      message: "the template's webhook could not be read: its webhook() threw",
    });
  });

  test('a URL with credentials is refused, not quoted', () => {
    const env = { WEBHOOK_SLACK_CS: 'https://user:secret@proxy.example/hook' };
    expect(webhookStatus('slack', config, 'churn', env)).toEqual({
      state: 'invalid',
      variables: ['WEBHOOK_SLACK_CS'],
    });
  });

  test('does not go to another webhook than the one shown', async () => {
    const sent: unknown[] = [];
    const send = (own: string | undefined, url: string) =>
      sendTestWebhook({
        channel: 'slack',
        config,
        request: parseWebhookRequest('slack', JSON.stringify({ key: 'churn', own })),
        env: { WEBHOOK_SLACK_CS: url },
        senders: () => ({
          send: (message) => {
            sent.push(message.template);
            return Promise.resolve(undefined);
          },
        }),
      });
    const { id } = webhookStatus('slack', config, 'churn', { WEBHOOK_SLACK_CS: SLACK });
    await expect(send(id, `${SLACK}-live`)).rejects.toMatchObject({ status: 409 });
    /* A page from before this check. */
    expect(() => send(undefined, SLACK)).toThrow(/reload the page/);
    expect(sent).toEqual([]);
    await send(id, SLACK);
    expect(sent).toEqual(['churn']);
  });

  test('asks Discord to answer once the message is saved; a refusal it cannot read stays one', async () => {
    const original = globalThis.fetch;
    const urls: string[] = [];
    let response = new Response('{}', { status: 200 });
    globalThis.fetch = (input) => {
      urls.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(response);
    };
    const send = () =>
      sendTestWebhook({
        channel: 'discord',
        config,
        request: { key: 'joined' },
        env: { WEBHOOK_DISCORD: `${DISCORD}?thread_id=7` },
      });
    try {
      await send();
      expect(urls).toEqual([`${DISCORD}?thread_id=7&wait=true`]);
      const broken = new ReadableStream({ start: (stream) => stream.error(new Error('cut')) });
      response = new Response(broken, { status: 400 });
      await expect(send()).rejects.toMatchObject({
        status: 502,
        message: 'not delivered: HTTP 400',
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  test('says what Discord said to a message it refuses', async () => {
    const original = globalThis.fetch;
    globalThis.fetch = () => Promise.resolve(new Response('{"embeds":["0"]}', { status: 400 }));
    try {
      await expect(
        sendTestWebhook({
          channel: 'discord',
          config,
          request: { key: 'joined' },
          env: { WEBHOOK_DISCORD: DISCORD },
        })
      ).rejects.toMatchObject({
        status: 502,
        message: 'not delivered: HTTP 400: {"embeds":["0"]}',
      });
    } finally {
      globalThis.fetch = original;
    }
  });

  test('a pasted URL has to be a webhook of that service', () => {
    expect(isWebhookUrl('slack', SLACK)).toBe(true);
    expect(isWebhookUrl('discord', DISCORD)).toBe(true);
    expect(isWebhookUrl('discord', 'https://discordapp.com/api/v10/webhooks/1/x')).toBe(true);
    for (const url of [
      DISCORD,
      'http://hooks.slack.com/services/T0/B0/x',
      'https://hooks.slack.com.evil.test/services/T0/B0/x',
      'https://hooks.slack.com@evil.test/services/x',
      'https://hooks.slack.com:8443/services/x',
      'https://hooks.slack.com/',
      'http://localhost:8080/',
      'nope',
      42,
    ]) {
      expect(isWebhookUrl('slack', url)).toBe(false);
    }
    expect(isWebhookUrl('discord', 'https://discord.com/api/users/@me')).toBe(false);
    expect(() =>
      parseWebhookRequest('slack', JSON.stringify({ key: 'churn', webhook: DISCORD }))
    ).toThrow(/expected a Slack incoming webhook/);
  });

  test('posts what the template says to its own webhook, or to the one given', async () => {
    const posted: { url: string; body: unknown }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((url: string, init?: RequestInit) => {
      posted.push({ url, body: JSON.parse(init?.body as string) });
      return Promise.resolve(new Response('ok'));
    }) as typeof fetch;
    try {
      const env = { WEBHOOK_SLACK_CS: SLACK };
      /* Through the real sender, which reads the template's `webhook(env)` itself. */
      await sendTestWebhook({ channel: 'slack', config, request: { key: 'churn' }, env });
      const other = `${SLACK}-other`;
      await sendTestWebhook({
        channel: 'slack',
        config,
        request: { key: 'churn', props: { plan: 'free' }, webhook: other },
        env,
      });
      expect(posted).toEqual([
        { url: SLACK, body: { text: 'A pro subscriber left' } },
        { url: other, body: { text: 'A free subscriber left' } },
      ]);
    } finally {
      globalThis.fetch = original;
    }
  });

  test('says what it could not do', async () => {
    const attempt = (
      request: Parameters<typeof sendTestWebhook>[0]['request'],
      env: Record<string, string>,
      senders?: SenderFactory
    ) =>
      sendTestWebhook({
        channel: 'slack',
        config,
        request,
        env,
        ...(senders === undefined ? {} : { senders }),
      });
    await expect(attempt({ key: 'churn' }, {})).rejects.toMatchObject({
      status: 412,
      message: "the template's webhook is not set: WEBHOOK_SLACK_CS",
    });
    await expect(attempt({ key: 'nope' }, {})).rejects.toMatchObject({ status: 404 });
    await expect(
      attempt({ key: 'churn', props: { plan: 1 } }, { WEBHOOK_SLACK_CS: SLACK })
    ).rejects.toMatchObject({ status: 422, issues: [{ path: 'plan' }] });
    /* Settled without being delivered is a success to a journey, and a failure here. */
    const { senders } = capture(() => Promise.resolve({ delivered: false, reason: 'no_service' }));
    await expect(
      attempt({ key: 'churn' }, { WEBHOOK_SLACK_CS: SLACK }, senders)
    ).rejects.toMatchObject({
      status: 502,
      message: 'not delivered: no_service. The webhook was deleted or turned off.',
    });
  });
});

describe('push', () => {
  const apns = { topic: 'io.acme.app', keyId: 'KEY', teamId: 'TEAM' };

  test('names what a phone still needs, and nothing for this browser', async () => {
    expect(await pushStatus(config, {}, vapid)).toEqual({
      web: { publicKey: 'studio-public', own: false },
      ios: { missing: ['push.apns', 'APNS_PRIVATE_KEY_BASE64'] },
      android: { missing: ['push.fcm', 'GOOGLE_APPLICATION_CREDENTIALS_BASE64'] },
      lookup: 'no_source',
    });
    expect(await pushStatus(config, {}, vapid, () => Promise.resolve({}))).toMatchObject({
      lookup: 'no_devices',
    });
    expect(
      await pushStatus(config, {}, vapid, () => Promise.resolve({ devices: () => [] }))
    ).toMatchObject({
      lookup: 'ready',
    });
    const set = configWith({ apns, web: { subject: 'mailto:a@acme.test' } });
    expect(
      await pushStatus(
        set,
        {
          APNS_PRIVATE_KEY_BASE64: 'k',
          VAPID_PUBLIC_KEY: 'own-public',
          VAPID_PRIVATE_KEY: 'own-private',
          ENVIRONMENT: 'production',
        },
        vapid
      )
    ).toMatchObject({
      web: { publicKey: 'own-public', own: true },
      ios: { missing: [] },
    });
  });

  test('a browser gets it signed with the studio key, when the project has none', async () => {
    const { calls, messages, senders } = capture();
    await sendTestPush({
      config,
      request: {
        key: 'nudge',
        platform: 'web',
        to: { token: '{"endpoint":"x"}' },
        publicKey: 'studio-public',
      },
      env: {},
      vapid,
      senders,
    });
    expect(calls[0]?.env).toMatchObject({
      VAPID_PUBLIC_KEY: 'studio-public',
      VAPID_PRIVATE_KEY: 'studio-private',
    });
    expect(calls[0]?.config.push?.web).toEqual({ subject: 'https://sendwend.com' });
    expect(messages[0]).toMatchObject({
      channel: 'push',
      template: 'nudge',
      props: { name: 'Ada' },
      recipient: '{"endpoint":"x"}',
      device: { token: '{"endpoint":"x"}', platform: 'web' },
    });
  });

  test('a phone is sent to in development unless told otherwise, straight to APNs', async () => {
    const { calls, senders } = capture(() =>
      Promise.resolve({ delivered: true, providerMessageId: 'id' })
    );
    const request = { key: 'nudge', platform: 'ios', to: { token: 'abc' } } as const;
    const env = { APNS_PRIVATE_KEY_BASE64: 'k', APNS_RELAY_ORIGIN: 'http://localhost:8280' };
    expect(
      await sendTestPush({ config: configWith({ apns }), request, env, vapid, senders })
    ).toEqual({ platform: 'ios', providerMessageId: 'id' });
    expect(calls[0]?.env).toEqual({ APNS_PRIVATE_KEY_BASE64: 'k', ENVIRONMENT: 'development' });
    await expect(sendTestPush({ config, request, env, vapid, senders })).rejects.toMatchObject({
      status: 412,
      message: 'not set up for ios: push.apns',
    });
  });

  test('tells a refusal from a push service it never reached', async () => {
    const request = {
      key: 'nudge',
      platform: 'web',
      to: { token: '{}' },
      publicKey: 'studio-public',
    } as const;
    const attempt = (answer: () => ReturnType<Sender['send']>) =>
      sendTestPush({ config, request, env: {}, vapid, senders: capture(answer).senders });
    await expect(
      attempt(() => Promise.resolve({ delivered: false, reason: 'Refused403' }))
    ).rejects.toMatchObject({ status: 502 });
    await expect(
      attempt(() => Promise.resolve({ delivered: false, reason: 'Gone' }))
    ).rejects.toMatchObject({ status: 410 });
    await expect(
      attempt(() => Promise.reject(new TypeError('fetch failed')))
    ).rejects.toMatchObject({ status: 504 });
  });

  test('refuses a subscription made with another key than it would sign with', async () => {
    const { messages, senders } = capture();
    await expect(
      sendTestPush({
        config,
        request: { key: 'nudge', platform: 'web', to: { token: '{}' }, publicKey: 'older' },
        env: {},
        vapid,
        senders,
      })
    ).rejects.toMatchObject({ status: 409 });
    expect(messages).toEqual([]);
  });

  test("finds someone's devices on one platform, and names them without their tokens", async () => {
    const asked: string[] = [];
    const stats = {
      devices: (who: string) => {
        asked.push(who);
        return [
          {
            id: 'ada',
            name: 'Ada',
            email: 'ada@acme.test',
            devices: [
              { token: 'secret-ios-new', platform: 'ios', updatedAt: '2026-12-20T00:00:00.000Z' },
              { token: 'secret-android', platform: 'android' },
              { token: 'secret-ios-old', platform: 'ios' },
            ],
          },
        ];
      },
    };
    const found = await findDevices(stats, 'ada@acme.test', 'ios');
    expect(JSON.stringify(found)).not.toContain('secret');
    expect(found[0]?.devices.map(({ ending }) => ending)).toEqual(['os-new', 'os-old']);

    /* The page names the device it chose, and the server reads its token again. */
    const { messages, senders } = capture();
    const send = (device: string) =>
      sendTestPush({
        config: configWith({ apns }),
        request: { key: 'nudge', platform: 'ios', to: { who: 'ada@acme.test', device } },
        env: { APNS_PRIVATE_KEY_BASE64: 'k' },
        vapid,
        stats: () => Promise.resolve(stats),
        senders,
      });
    await send(found[0]?.devices[1]?.ref ?? '');
    expect(messages[0]).toMatchObject({ recipient: 'secret-ios-old' });
    await expect(send('gone')).rejects.toMatchObject({ status: 409 });
    const android = (await findDevices(stats, 'ada@acme.test', 'android'))[0]?.devices[0]?.ref;
    await expect(send(android ?? '')).rejects.toMatchObject({ status: 409 });
    expect(new Set(asked)).toEqual(new Set(['ada@acme.test']));
  });

  test('says what to set where people cannot be looked up', async () => {
    await expect(findDevices(undefined, 'ada', 'ios')).rejects.toMatchObject({
      status: 412,
      message: expect.stringContaining('--database-url') as string,
    });
    await expect(findDevices({}, 'ada', 'ios')).rejects.toThrow(/defines no devices/);
    expect(() => parseDevicesRequest('{"who":" ","platform":"ios"}')).toThrow(/email or user id/);
  });

  test('a stats source that does not load stops the lookup, and nothing else', async () => {
    const stats = () => Promise.reject(new Error('DATABASE_URL is not set'));
    expect(await pushStatus(config, {}, vapid, stats)).toMatchObject({
      web: { publicKey: 'studio-public' },
      lookup: 'failed',
      lookupError: 'DATABASE_URL is not set',
    });
    const { messages, senders } = capture();
    const request = {
      key: 'nudge',
      platform: 'web',
      to: { token: '{}' },
      publicKey: 'studio-public',
    } as const;
    await sendTestPush({ config, request, env: {}, vapid, stats, senders });
    expect(messages).toHaveLength(1);
  });

  test('offers an iOS token to the other APNs environment when one does not know it', async () => {
    const tried: unknown[] = [];
    const attempt = (known: 'sandbox' | 'production' | 'neither') => {
      tried.length = 0;
      const senders: SenderFactory = (sending) => ({
        send: () => {
          const environment = sending.push?.apns?.environment?.development ?? 'sandbox';
          tried.push(environment);
          return Promise.resolve(
            environment === known
              ? { delivered: true }
              : { delivered: false, reason: 'BadDeviceToken' }
          );
        },
      });
      return sendTestPush({
        config: configWith({ apns }),
        request: { key: 'nudge', platform: 'ios', to: { token: 'abc' } },
        env: { APNS_PRIVATE_KEY_BASE64: 'k' },
        vapid,
        senders,
      });
    };
    await attempt('sandbox');
    expect(tried).toEqual(['sandbox']);
    await attempt('production');
    expect(tried).toEqual(['sandbox', 'production']);
    /* A key made for production only is refused by sandbox outright, and thrown. */
    tried.length = 0;
    await sendTestPush({
      config: configWith({ apns }),
      request: { key: 'nudge', platform: 'ios', to: { token: 'abc' } },
      env: { APNS_PRIVATE_KEY_BASE64: 'k' },
      vapid,
      senders: (sending) => ({
        send: () => {
          const environment = sending.push?.apns?.environment?.development ?? 'sandbox';
          tried.push(environment);
          return environment === 'production'
            ? Promise.resolve({ delivered: true })
            : Promise.reject(
                Object.assign(new Error('403'), { reason: 'BadEnvironmentKeyInToken' })
              );
        },
      }),
    });
    expect(tried).toEqual(['sandbox', 'production']);
    /* That key, and a token from sandbox: both reasons, since either alone misleads. */
    await expect(
      sendTestPush({
        config: configWith({ apns }),
        request: { key: 'nudge', platform: 'ios', to: { token: 'abc' } },
        env: { APNS_PRIVATE_KEY_BASE64: 'k' },
        vapid,
        senders: (sending) => ({
          send: () =>
            sending.push?.apns?.environment?.development === 'production'
              ? Promise.resolve({ delivered: false, reason: 'BadDeviceToken' })
              : Promise.reject(
                  Object.assign(new Error('403'), { reason: 'BadEnvironmentKeyInToken' })
                ),
        }),
      })
    ).rejects.toThrow(/^sandbox: BadEnvironmentKeyInToken; production: BadDeviceToken/);
    await expect(attempt('neither')).rejects.toThrow(/does not know this token/);
    expect(tried).toEqual(['sandbox', 'production']);
  });

  test('takes one platform and one token', () => {
    expect(parsePushRequest('{"key":"nudge","platform":"ios","token":" abc "}')).toEqual({
      key: 'nudge',
      platform: 'ios',
      to: { token: 'abc' },
    });
    expect(() => parsePushRequest('{"key":"nudge","platform":"web","token":"{}"}')).toThrow(
      /subscribed/
    );
    expect(() => parsePushRequest('{"key":"nudge","platform":"tv","token":"a"}')).toThrow(
      /web, ios/
    );
    expect(() => parsePushRequest('{"key":"nudge","platform":"ios","token":" "}')).toThrow(/token/);
  });

  test('the studio key is made once, and only its owner can read it', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sendwend-vapid-')), 'deep', 'vapid.json');
    const made = await loadVapidKeys(file);
    expect(await loadVapidKeys(file)).toEqual(made);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(made);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

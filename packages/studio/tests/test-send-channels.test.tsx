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
import {
  type SenderFactory,
  isWebhookUrl,
  loadVapidKeys,
  parsePushRequest,
  parseWebhookRequest,
  pushStatus,
  sendTestPush,
  sendTestWebhook,
  webhookStatus,
} from '../src/server/test-send-channels';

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
    expect(set).toEqual({ ready: true, variables: ['WEBHOOK_SLACK_CS'] });
    expect(webhookStatus('slack', config, 'churn', {})).toEqual({
      ready: false,
      variables: ['WEBHOOK_SLACK_CS'],
    });
    expect(webhookStatus('discord', config, 'joined', {})).toEqual({
      ready: false,
      variables: ['WEBHOOK_DISCORD'],
    });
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
      ios: { missing: ['push.apns', 'APNS_PRIVATE_KEY_BASE64'], environment: 'sandbox' },
      android: { missing: ['push.fcm', 'GOOGLE_APPLICATION_CREDENTIALS_BASE64'] },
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
      ios: { missing: [], environment: 'production' },
    });
  });

  test('a browser gets it signed with the studio key, when the project has none', async () => {
    const { calls, messages, senders } = capture();
    await sendTestPush({
      config,
      request: {
        key: 'nudge',
        platform: 'web',
        token: '{"endpoint":"x"}',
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
    const request = { key: 'nudge', platform: 'ios', token: 'abc' } as const;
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
      token: '{}',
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
        request: { key: 'nudge', platform: 'web', token: '{}', publicKey: 'older' },
        env: {},
        vapid,
        senders,
      })
    ).rejects.toMatchObject({ status: 409 });
    expect(messages).toEqual([]);
  });

  test('takes one platform and one token', () => {
    expect(parsePushRequest('{"key":"nudge","platform":"ios","token":" abc "}')).toEqual({
      key: 'nudge',
      platform: 'ios',
      token: 'abc',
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

import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type JourneyConfigDefinition,
  defineConfig,
  pushTemplate,
  renderPushContent,
} from 'sendwend';
import { describe, expect, test } from 'vitest';
import * as z from 'zod/mini';
import {
  type SenderFactory,
  findDevices,
  loadVapidKeys,
  parseDevicesRequest,
  parsePushRequest,
  pushStatus,
  sendTestPush,
} from '../src/server/test-send-channels';

/* Test sends to a device: where they go, and what they refuse. */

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
    templates: { push: { nudge } },
    ...(push === undefined ? {} : { push }),
  });
const config = configWith();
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

  test('refuses a template it does not have, and props the template does', async () => {
    const send = (key: string, props?: Record<string, unknown>) =>
      sendTestPush({
        config,
        request: {
          key,
          platform: 'web',
          to: { token: '{"endpoint":"x"}' },
          publicKey: 'studio-public',
          ...(props === undefined ? {} : { props }),
        },
        env: {},
        vapid,
        senders: () => ({
          send: (message) => {
            renderPushContent(nudge, message.props);
            return Promise.resolve(undefined);
          },
        }),
      });
    await expect(send('nope')).rejects.toMatchObject({ status: 404 });
    await expect(send('nudge', { name: 1 })).rejects.toMatchObject({
      status: 422,
      issues: [{ path: 'name' }],
    });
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

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type JourneyConfig, type PushTemplate, isPushTemplate } from 'sendwend';
import { type VapidKeys, generateVapidKeys } from 'sendwend/webpush';
import type { DeviceOwner, StatsSource } from '../config';
import { messageOf } from './http';
import {
  OTHER_ENVIRONMENT,
  type OutboundMessage,
  type SenderFactory,
  deliver,
  has,
  projectConfig,
  projectSenders,
  sendEnvOf,
  templateOf,
} from './test-send-deliver';
import { type Env, TestSendError, parseBody } from './test-send-request';

/** Test sends to a device: this browser, a token pasted in, or a person's device looked up. */

const PLATFORMS = ['web', 'ios', 'android'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** What the page may know of push: the key a browser subscribes with, and what a phone still needs. */
export interface PushStatus {
  web: {
    publicKey: string;
    /** The project's own VAPID pair, rather than one the studio keeps for test sends. */
    own: boolean;
  };
  /** `missing` names what to add, in the config or the environment; empty when it can be sent to. */
  ios: { missing: string[] };
  android: { missing: string[] };
  /**
   * Whether people can be looked up: not without a stats source, nor by one without `devices`, nor
   * by one that does not load (`lookupError`). Nothing else about a push needs it.
   */
  lookup: 'ready' | 'no_source' | 'no_devices' | 'failed';
  lookupError?: string;
}

const apnsEnvironmentOf = (
  apns: NonNullable<JourneyConfig['push']>['apns'],
  mode: string
): 'sandbox' | 'production' =>
  apns?.environment?.[mode] ?? (mode === 'production' ? 'production' : 'sandbox');

async function webKeys(
  config: JourneyConfig,
  env: Env,
  vapid: () => Promise<VapidKeys>
): Promise<{ keys: VapidKeys; own: boolean }> {
  const own =
    config.push?.web !== undefined && has(env, 'VAPID_PUBLIC_KEY') && has(env, 'VAPID_PRIVATE_KEY');
  return own
    ? {
        keys: { publicKey: env.VAPID_PUBLIC_KEY ?? '', privateKey: env.VAPID_PRIVATE_KEY ?? '' },
        own,
      }
    : { keys: await vapid(), own };
}

/** The studio's stats source, loaded when asked for: a broken one must not stop other sends. */
export type StatsLoader = () => Promise<object | undefined>;

async function lookupStatus(
  stats: StatsLoader
): Promise<Pick<PushStatus, 'lookup' | 'lookupError'>> {
  try {
    const source = await stats();
    if (source === undefined) return { lookup: 'no_source' };
    return { lookup: devicesOf(source) === undefined ? 'no_devices' : 'ready' };
  } catch (error) {
    return {
      lookup: 'failed',
      lookupError: messageOf(error),
    };
  }
}

export async function pushStatus(
  config: unknown,
  env: Env,
  vapid: () => Promise<VapidKeys>,
  stats: StatsLoader = () => Promise.resolve(undefined)
): Promise<PushStatus> {
  const project = projectConfig(config);
  const { apns, fcm } = project.push ?? {};
  const { keys, own } = await webKeys(project, env, vapid);
  const missing = (configured: boolean, entry: string, secret: string) => [
    ...(configured ? [] : [entry]),
    ...(has(env, secret) ? [] : [secret]),
  ];
  return {
    web: { publicKey: keys.publicKey, own },
    ios: {
      missing: missing(apns !== undefined, 'push.apns', 'APNS_PRIVATE_KEY_BASE64'),
    },
    android: {
      missing: missing(fcm !== undefined, 'push.fcm', 'GOOGLE_APPLICATION_CREDENTIALS_BASE64'),
    },
    ...(await lookupStatus(stats)),
  };
}

export interface PushRequest {
  key: string;
  props?: Record<string, unknown>;
  platform: Platform;
  /**
   * A device token, or a browser's subscription as JSON; or someone's device as the lookup named
   * it, whose token the server reads again.
   */
  to: { token: string } | { who: string; device: string };
  /** The VAPID key the browser subscribed with: a push signed with another is refused by its service. */
  publicKey?: string;
}

export function parsePushRequest(body: string): PushRequest {
  const { rest, ...common } = parseBody(body);
  const platform = PLATFORMS.find((name) => name === rest.platform);
  if (platform === undefined) throw new TestSendError(400, 'expected web, ios or android');
  if (platform !== 'web' && typeof rest.who === 'string' && typeof rest.device === 'string') {
    return { ...common, platform, to: { who: rest.who, device: rest.device } };
  }
  const token = typeof rest.token === 'string' ? rest.token.trim() : '';
  if (token === '') throw new TestSendError(400, 'expected the device token to send to');
  if (platform !== 'web') return { ...common, platform, to: { token } };
  if (typeof rest.publicKey !== 'string' || rest.publicKey === '') {
    throw new TestSendError(400, 'expected the key the browser subscribed with');
  }
  return { ...common, platform, to: { token }, publicKey: rest.publicKey };
}

export async function sendTestPush(options: {
  config: unknown;
  request: PushRequest;
  env: Env;
  vapid: () => Promise<VapidKeys>;
  stats?: StatsLoader;
  senders?: SenderFactory;
}): Promise<{ platform: Platform; providerMessageId?: string }> {
  const { request, env, vapid, stats } = options;
  const config = projectConfig(options.config);
  const template: PushTemplate = templateOf(
    config.templates?.push,
    isPushTemplate,
    'push',
    request.key
  );
  let sendEnv = sendEnvOf(env);
  let { push } = config;
  if (request.platform === 'web') {
    const { keys } = await webKeys(config, env, vapid);
    if (keys.publicKey !== request.publicKey) {
      throw new TestSendError(409, 'the VAPID key has changed since: send again');
    }
    sendEnv = { ...sendEnv, VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey };
    push = { ...push, web: push?.web ?? { subject: 'https://sendwend.com' } };
  } else {
    const { missing } = (await pushStatus(config, env, vapid))[request.platform];
    if (missing.length > 0) {
      throw new TestSendError(412, `not set up for ${request.platform}: ${missing.join(', ')}`);
    }
  }
  const token = 'token' in request.to ? request.to.token : await tokenOf(await stats?.(), request);
  const send = (to: JourneyConfig['push']) =>
    deliver(
      (options.senders ?? projectSenders)(
        { ...config, templates: { push: { [template.id]: template } }, push: to },
        sendEnv
      ),
      {
        channel: 'push',
        template: template.id,
        props: (request.props ?? { ...template.preview }) as OutboundMessage['props'],
        recipient: token,
        device: { token, platform: request.platform },
        topic: template.topic,
      }
    );
  const apns = push?.apns;
  const sent = await send(push).catch((error: unknown) => {
    /*
     * A token says nothing of the APNs environment it is from, and someone's devices may be from
     * either: a build run from Xcode, or the App Store's. A key can be limited to one as well.
     * Refused by one, it is offered to the other.
     */
    const elsewhere =
      request.platform === 'ios' &&
      apns !== undefined &&
      error instanceof TestSendError &&
      error.reason !== undefined &&
      OTHER_ENVIRONMENT.has(error.reason);
    if (!elsewhere) throw error;
    const mode = sendEnv.ENVIRONMENT ?? 'development';
    const first = apnsEnvironmentOf(apns, mode);
    const other = first === 'sandbox' ? 'production' : 'sandbox';
    return send({
      ...push,
      apns: { ...apns, environment: { ...apns.environment, [mode]: other } },
    }).catch((second: unknown) => {
      if (!(second instanceof TestSendError) || second.reason === error.reason) throw second;
      /* Refused for two reasons: one alone would send them after the wrong cause. */
      throw new TestSendError(
        502,
        `${first}: ${error.reason ?? error.message}; ${other}: ${second.reason ?? second.message}. ` +
          'BadEnvironmentKeyInToken is an APNs key limited to one environment, BadDeviceToken a token from the other one.'
      );
    });
  });
  return { platform: request.platform, ...sent };
}

/* ------------------------------ Whose devices ------------------------------ */

const devicesOf = (stats: object | undefined): StatsSource['devices'] => {
  const source: StatsSource = stats ?? {};
  return typeof source.devices === 'function' ? source.devices.bind(source) : undefined;
};

/** A device as the page sees it. `ref` names it in a send; the token itself stays here. */
export interface FoundDevice {
  ref: string;
  /** The token's last characters, to tell one from another. */
  ending: string;
  updatedAt: string | undefined;
}

export interface FoundOwner {
  id: string;
  name: string | undefined;
  email: string | undefined;
  devices: FoundDevice[];
}

/** One-way, so it can be named to the page and found again without keeping anything. */
const refOf = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 24);

async function ownersOf(stats: object | undefined, who: string): Promise<DeviceOwner[]> {
  const devices = devicesOf(stats);
  if (devices === undefined) {
    throw new TestSendError(
      412,
      stats === undefined
        ? 'no database to look people up in: start the studio with sendwend dev --database-url'
        : 'the stats source defines no devices()'
    );
  }
  return devices(who);
}

export function parseDevicesRequest(body: string): { who: string; platform: Platform } {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new TestSendError(400, 'the body must be JSON');
  }
  const { who, platform } = (value ?? {}) as Record<string, unknown>;
  const wanted = PLATFORMS.find((name) => name === platform);
  if (typeof who !== 'string' || who.trim() === '' || wanted === undefined) {
    throw new TestSendError(400, 'expected an email or user id, and a platform');
  }
  return { who: who.trim(), platform: wanted };
}

export async function findDevices(
  stats: object | undefined,
  who: string,
  platform: Platform
): Promise<FoundOwner[]> {
  const owners = await ownersOf(stats, who);
  /* Field by field: whatever else the source answers, its tokens above all, goes no further. An
     undefined one is left out of the JSON. */
  return owners.map(({ id, name, email, devices }) => ({
    id,
    name,
    email,
    devices: devices
      .filter((device) => device.platform === platform)
      .map(({ token, updatedAt }) => ({ ref: refOf(token), ending: token.slice(-6), updatedAt })),
  }));
}

/** The token the page chose by its `ref`, read again: it may have been replaced since. */
async function tokenOf(stats: object | undefined, request: PushRequest): Promise<string> {
  if ('token' in request.to) return request.to.token;
  const { who, device } = request.to;
  const found = (await ownersOf(stats, who))
    .flatMap(({ devices }) => devices)
    .find(({ token, platform }) => platform === request.platform && refOf(token) === device);
  if (found === undefined) {
    throw new TestSendError(409, 'that device is no longer registered to them: choose another');
  }
  return found.token;
}

/**
 * The VAPID pair for a project without one: made once and kept in the user's cache, since a
 * browser's subscription is bound to the key it was made with. Never written to the project; it
 * can only reach browsers that subscribed on this studio's own page.
 */
let studioKeys: Promise<VapidKeys> | undefined;
export function studioVapidKeys(
  file = join(homedir(), '.cache', 'sendwend-studio', 'vapid.json')
): Promise<VapidKeys> {
  studioKeys ??= loadVapidKeys(file);
  return studioKeys;
}

export async function loadVapidKeys(file: string): Promise<VapidKeys> {
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8')) as Partial<VapidKeys>;
    if (typeof kept.publicKey === 'string' && typeof kept.privateKey === 'string') {
      return { publicKey: kept.publicKey, privateKey: kept.privateKey };
    }
  } catch {
    /* None yet, or not readable: a new pair. */
  }
  const keys = await generateVapidKeys();
  try {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  } catch {
    /* Nowhere to keep it: this pair lasts until the studio stops, and the browser subscribes again. */
  }
  return keys;
}

/**
 * The service worker that shows a test push, registered by the page on its own scope: it handles
 * no fetches and controls no page. A project's own worker decides how its pushes look; this one
 * shows what the template says.
 */
export const PUSH_WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  const { title, body, image, url } = event.data.json();
  event.waitUntil(self.registration.showNotification(title, { body, image, data: { url } }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data && event.notification.data.url;
  if (url) event.waitUntil(self.clients.openWindow(url));
});
`;

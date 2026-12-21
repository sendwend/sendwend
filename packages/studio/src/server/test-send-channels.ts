import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type DiscordTemplate,
  type JourneyConfig,
  type PushTemplate,
  type SlackTemplate,
  isConfig,
  isDiscordTemplate,
  isPushTemplate,
  isSlackTemplate,
} from 'sendwend';
import { channelsFromConfig, createProviderCache, http2Fetch } from 'sendwend/node';
import { type VapidKeys, generateVapidKeys } from 'sendwend/webpush';
import type { DeviceOwner, StatsSource } from '../config';
import { type Env, TestSendError, isValidationError, parseBody } from './test-send-request';

/**
 * Test sends to Slack, Discord and a device, through the senders a deployed journey uses
 * (`channelsFromConfig`): the same rendering, the same request, the same reading of the answer.
 * Only who receives it is the studio's to say.
 */

type MessageSender = ReturnType<typeof channelsFromConfig>;
type OutboundMessage = Parameters<MessageSender['send']>[0];

/** Only for tests: the sender the config and environment would get. */
export type SenderFactory = (
  config: JourneyConfig,
  env: Env,
  options?: { fetch?: typeof fetch }
) => MessageSender;

/*
 * For as long as the studio runs: Apple refuses a sender that signs a new token for every push
 * (TooManyProviderTokenUpdates), and one connection to it serves them all.
 */
const providers = createProviderCache();
const apnsFetch = http2Fetch();

const projectSenders: SenderFactory = (config, env, options) =>
  channelsFromConfig(config, env as unknown as Parameters<typeof channelsFromConfig>[1], {
    apnsFetch,
    providers,
    ...options,
  });

function projectConfig(config: unknown): JourneyConfig {
  if (!isConfig(config)) throw new TestSendError(500, 'the project config did not load');
  return config;
}

/** By id, as the page keys its registries and the Worker renders. */
function templateOf<T extends { id: string }>(
  registry: object | undefined,
  is: (value: unknown) => value is T,
  channel: string,
  key: string
): T {
  const template = Object.values(registry ?? {}).find(
    (entry: unknown): entry is T => is(entry) && entry.id === key
  );
  if (template === undefined) {
    throw new TestSendError(404, `no ${channel} template '${key}' is registered`);
  }
  return template;
}

/** Hand one message to the sender; anything but a delivery is an error that says why. */
async function deliver(
  sender: MessageSender,
  message: Omit<
    OutboundMessage,
    'workflow' | 'instanceId' | 'nodeId' | 'subject' | 'idempotencyKey'
  >
): Promise<{ providerMessageId?: string }> {
  let result: Awaited<ReturnType<MessageSender['send']>>;
  try {
    result = await sender.send({
      ...message,
      /* No journey sent it: these name it in a sender's own log lines. */
      workflow: 'studio-test',
      instanceId: 'studio-test',
      nodeId: 'studio-test',
      subject: 'studio-test',
      /* Every click is its own copy: a device must not collapse the second onto the first. */
      idempotencyKey: `studio-test:${randomUUID()}`,
    });
  } catch (error) {
    if (isValidationError(error)) {
      throw new TestSendError(422, 'the props do not match the template', error.issues);
    }
    throw new TestSendError(
      unanswered(error) ? 504 : 502,
      error instanceof Error ? error.message : String(error),
      undefined,
      reasonOf(error)
    );
  }
  if (result === undefined) return {};
  if (!result.delivered) {
    throw new TestSendError(
      DROPPED.has(result.reason) ? 410 : 502,
      refusal(result.reason),
      undefined,
      result.reason
    );
  }
  return result.providerMessageId === undefined
    ? {}
    : { providerMessageId: result.providerMessageId };
}

/** A provider's word for a request it refuses for good, as the sender's error carries it. */
function reasonOf(error: unknown): string | undefined {
  const reason = error instanceof Error && 'reason' in error ? error.reason : undefined;
  return typeof reason === 'string' ? reason : undefined;
}

/** The provider was never reached, as against refusing: `fetch failed`, or no answer to a send. */
function unanswered(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'UnansweredSendError' ||
    error.message === 'fetch failed' ||
    (error.cause !== undefined && unanswered(error.cause))
  );
}

/** APNs refusals the other of its environments may not share. */
const OTHER_ENVIRONMENT: ReadonlySet<string> = new Set([
  'BadDeviceToken',
  'BadEnvironmentKeyInToken',
]);

/** A browser subscription that is no more: the page makes a new one and sends again. */
const DROPPED: ReadonlySet<string> = new Set(['Gone', 'NotFound', 'InvalidSubscription']);

/** A provider's reason, with what usually is behind the ones a test runs into. */
function refusal(reason: string): string {
  const hint = HINTS[reason];
  return hint === undefined ? `not delivered: ${reason}` : `not delivered: ${reason}. ${hint}`;
}

const HINTS: Record<string, string> = {
  UnknownWebhook: 'The webhook was deleted, or its URL is not complete.',
  no_service: 'The webhook was deleted or turned off.',
  BadDeviceToken: 'APNs does not know this token, in sandbox or in production.',
  DeviceTokenNotForTopic: 'The token is another app’s: check push.apns.topic.',
  Unregistered: 'The app was removed from the device, or the token is an old one.',
  UNREGISTERED: 'The app was removed from the device, or the token is an old one.',
  SENDER_ID_MISMATCH: 'The token belongs to another Firebase project.',
  INVALID_ARGUMENT: 'FCM did not accept the token.',
};

const has = (env: Env, name: string): boolean => (env[name] ?? '').trim() !== '';

/**
 * The environment a test is sent in. `ENVIRONMENT` unset means production to a deployed host, but
 * here someone trying a template out: a webhook chosen by it is the test channel's, and a phone at
 * hand runs a build from Xcode, whose token is a sandbox one. The APNs relay is for workerd, which
 * has no HTTP/2; Node speaks to APNs itself.
 */
function sendEnvOf(env: Env): Env {
  const { APNS_RELAY_ORIGIN: _, ...rest } = env;
  return { ...rest, ENVIRONMENT: has(env, 'ENVIRONMENT') ? env.ENVIRONMENT : 'development' };
}

/* ---------------------------- Slack and Discord ---------------------------- */

export const WEBHOOK_CHANNELS = ['slack', 'discord'] as const;
export type WebhookChannel = (typeof WEBHOOK_CHANNELS)[number];

export const isWebhookChannel = (value: string): value is WebhookChannel =>
  (WEBHOOK_CHANNELS as readonly string[]).includes(value);

/** What the page may know: which variables name the template's webhook, never the URL. */
export interface WebhookStatus {
  /**
   * The template's own webhook: usable, not set, set to what is not a URL, or its `webhook()`
   * failed in a way that does not tell the two apart.
   */
  state: 'ready' | 'missing' | 'invalid' | 'failed';
  /** Those that hold it; those to look at when it is not usable. */
  variables: string[];
  /** Tells a usable one from the next, and nothing of its URL: sent back with a send. */
  id?: string;
}

function webhookTemplate(
  channel: WebhookChannel,
  config: JourneyConfig,
  key: string
): SlackTemplate | DiscordTemplate {
  return channel === 'slack'
    ? templateOf(config.templates?.slack, isSlackTemplate, channel, key)
    : templateOf(config.templates?.discord, isDiscordTemplate, channel, key);
}

/** The template's webhook in this environment: the URL for a send, and what the page may know of it. */
function readWebhook(
  template: SlackTemplate | DiscordTemplate,
  env: Env
): WebhookStatus & { url?: string } {
  const sending = sendEnvOf(env);
  const read = new Set<string>();
  const watched = new Proxy(sending, {
    get(target, name) {
      if (typeof name === 'string') read.add(name);
      return Reflect.get(target, name) as unknown;
    },
  });
  let url: unknown;
  let threw = false;
  try {
    url = template.webhook(watched);
  } catch {
    /* Its message may quote the value it did not like, which is a secret: the names are enough. */
    threw = true;
  }
  /* It picks a webhook and never holds one: named only when nothing else explains its absence. */
  const byMode = read.delete('ENVIRONMENT') ? ['ENVIRONMENT'] : [];
  const names = [...read];
  /* It may read more than the one it uses, such as a fallback. */
  const holding = names.filter((name) => url !== undefined && sending[name] === url);
  if (typeof url === 'string' && isHttpUrl(url)) {
    const id = createHash('sha256').update(url).digest('hex').slice(0, 16);
    return { state: 'ready', url, id, variables: holding.length > 0 ? holding : names };
  }
  const set = names.filter((name) => has(sending, name));
  const unset = names.filter((name) => !has(sending, name));
  if (threw && (names.length === 0 || (set.length > 0 && unset.length > 0))) {
    return { state: 'failed', variables: names.length > 0 ? names : byMode };
  }
  const missing = threw ? set.length === 0 : typeof url !== 'string' || url.trim() === '';
  return missing
    ? { state: 'missing', variables: unset.length > 0 ? unset : byMode.length > 0 ? byMode : names }
    : { state: 'invalid', variables: holding.length > 0 ? holding : set };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    /* fetch refuses one with credentials, and quotes all of it. */
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

export function webhookStatus(
  channel: WebhookChannel,
  config: unknown,
  key: string,
  env: Env
): WebhookStatus {
  const { url: _, ...status } = readWebhook(
    webhookTemplate(channel, projectConfig(config), key),
    env
  );
  return status;
}

/**
 * Whether a pasted URL is an incoming webhook of that service, and nothing else: the dev server
 * makes the request, so it must not be told to make one anywhere the page likes.
 */
export function isWebhookUrl(channel: WebhookChannel, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    return false;
  }
  return channel === 'slack'
    ? url.hostname === 'hooks.slack.com' &&
        /^\/(?:services|workflows|triggers)\/./.test(url.pathname)
    : /^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(url.hostname) &&
        /^\/api\/(?:v\d+\/)?webhooks\/\d+\/./.test(url.pathname);
}

export interface WebhookRequest {
  key: string;
  props?: Record<string, unknown>;
  /** The `id` of the template's own webhook as shown: a send must not go to another one. */
  own?: string;
  /** A webhook given for this send; the template's own without one. */
  webhook?: string;
}

export function parseWebhookRequest(channel: WebhookChannel, body: string): WebhookRequest {
  const { rest, ...common } = parseBody(body);
  if (rest.webhook === undefined) {
    if (typeof rest.own !== 'string') {
      throw new TestSendError(
        400,
        'expected `webhook`, or `own`, the template’s webhook as shown: reload the page'
      );
    }
    return { ...common, own: rest.own };
  }
  if (!isWebhookUrl(channel, rest.webhook)) {
    throw new TestSendError(
      400,
      channel === 'slack'
        ? 'expected a Slack incoming webhook, https://hooks.slack.com/services/…'
        : 'expected a Discord webhook, https://discord.com/api/webhooks/…'
    );
  }
  return { ...common, webhook: rest.webhook };
}

export async function sendTestWebhook(options: {
  channel: WebhookChannel;
  config: unknown;
  request: WebhookRequest;
  env: Env;
  senders?: SenderFactory;
}): Promise<{ target: 'template' | 'given' }> {
  const { channel, request, env } = options;
  const config = projectConfig(options.config);
  const template = webhookTemplate(channel, config, request.key);
  const own = readWebhook(template, env);
  const url = request.webhook ?? own.url;
  if (url === undefined) {
    const names =
      own.variables.join(', ') ||
      (own.state === 'failed' ? 'its webhook() threw' : 'its webhook() returned nothing');
    const problem = {
      invalid: 'is not a valid URL',
      failed: 'could not be read',
      missing: 'is not set',
      ready: 'is not set',
    }[own.state];
    throw new TestSendError(412, `the template's webhook ${problem}: ${names}`);
  }
  if (request.webhook === undefined && request.own !== undefined && request.own !== own.id) {
    throw new TestSendError(
      409,
      "the template's webhook changed since it was shown; see where it posts now, and send again"
    );
  }
  /* What the service said to a refusal: the sender keeps the status of a Discord one, not the text. */
  let said = '';
  const listening: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (!response.ok) {
      /* A refusal stays one when its text cannot be read. */
      const text = await response
        .clone()
        .text()
        .catch(() => '');
      said = text.trim().slice(0, 500);
    }
    return response;
  };
  let postTo = url;
  if (channel === 'discord') {
    /* Without it Discord answers before it saves the message, and says nothing when it does not. */
    const waiting = new URL(url);
    waiting.searchParams.set('wait', 'true');
    postTo = waiting.href;
  }
  const only = { [template.id]: { ...template, webhook: () => postTo } };
  const sender = (options.senders ?? projectSenders)(
    { ...config, templates: { [channel]: only } },
    env,
    { fetch: listening }
  );
  try {
    await deliver(sender, {
      channel,
      template: template.id,
      props: (request.props ?? { ...template.preview }) as OutboundMessage['props'],
    });
  } catch (error) {
    if (!(error instanceof TestSendError) || said === '' || error.message.includes(said)) {
      throw error;
    }
    throw new TestSendError(error.status, `${error.message}: ${said}`, error.issues, error.reason);
  }
  return { target: request.webhook === undefined ? 'template' : 'given' };
}

/* ----------------------------------- Push ---------------------------------- */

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
      lookupError: error instanceof Error ? error.message : String(error),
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

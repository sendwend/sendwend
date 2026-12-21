import { randomUUID } from 'node:crypto';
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
import { type Env, TestSendError, isValidationError, parseBody } from './test-send-request';

/**
 * Test sends to Slack, Discord and a device, through the senders a deployed journey uses
 * (`channelsFromConfig`): the same rendering, the same request, the same reading of the answer.
 * Only who receives it is the studio's to say.
 */

type MessageSender = ReturnType<typeof channelsFromConfig>;
type OutboundMessage = Parameters<MessageSender['send']>[0];

/** Only for tests: the sender the config and environment would get. */
export type SenderFactory = (config: JourneyConfig, env: Env) => MessageSender;

/*
 * For as long as the studio runs: Apple refuses a sender that signs a new token for every push
 * (TooManyProviderTokenUpdates), and one connection to it serves them all.
 */
const providers = createProviderCache();
const apnsFetch = http2Fetch();

const projectSenders: SenderFactory = (config, env) =>
  channelsFromConfig(config, env as unknown as Parameters<typeof channelsFromConfig>[1], {
    apnsFetch,
    providers,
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
      error instanceof Error ? error.message : String(error)
    );
  }
  if (result === undefined) return {};
  if (!result.delivered) {
    throw new TestSendError(DROPPED.has(result.reason) ? 410 : 502, refusal(result.reason));
  }
  return result.providerMessageId === undefined
    ? {}
    : { providerMessageId: result.providerMessageId };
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
  BadDeviceToken:
    'The token is not one of this APNs environment: a build run from Xcode is sandbox, TestFlight and the App Store are production (set ENVIRONMENT).',
  DeviceTokenNotForTopic: 'The token is another app’s: check push.apns.topic.',
  Unregistered: 'The app was removed from the device, or the token is an old one.',
  UNREGISTERED: 'The app was removed from the device, or the token is an old one.',
  SENDER_ID_MISMATCH: 'The token belongs to another Firebase project.',
  INVALID_ARGUMENT: 'FCM did not accept the token.',
};

/* ---------------------------- Slack and Discord ---------------------------- */

export const WEBHOOK_CHANNELS = ['slack', 'discord'] as const;
export type WebhookChannel = (typeof WEBHOOK_CHANNELS)[number];

export const isWebhookChannel = (value: string): value is WebhookChannel =>
  (WEBHOOK_CHANNELS as readonly string[]).includes(value);

/** What the page may know: which variables name the template's webhook, never the URL. */
export interface WebhookStatus {
  /** The template's own webhook is set. */
  ready: boolean;
  variables: string[];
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

/** The template's webhook in this environment, and the variables its `webhook(env)` read. */
function readWebhook(template: SlackTemplate | DiscordTemplate, env: Env) {
  const variables = new Set<string>();
  const watched = new Proxy(env, {
    get(target, name) {
      if (typeof name === 'string') variables.add(name);
      return Reflect.get(target, name) as unknown;
    },
  });
  let url: unknown;
  try {
    url = template.webhook(watched);
  } catch {
    /* It read something this environment does not have: not set, as far as a send goes. */
    url = undefined;
  }
  return {
    url: typeof url === 'string' && url !== '' ? url : undefined,
    variables: [...variables],
  };
}

export function webhookStatus(
  channel: WebhookChannel,
  config: unknown,
  key: string,
  env: Env
): WebhookStatus {
  const { url, variables } = readWebhook(webhookTemplate(channel, projectConfig(config), key), env);
  return { ready: url !== undefined, variables };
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
  /** A webhook given for this send; the template's own without one. */
  webhook?: string;
}

export function parseWebhookRequest(channel: WebhookChannel, body: string): WebhookRequest {
  const { rest, ...common } = parseBody(body);
  if (rest.webhook === undefined) return common;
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
    throw new TestSendError(
      412,
      `the template's webhook is not set: ${own.variables.join(', ') || 'its webhook() returned nothing'}`
    );
  }
  const only = { [template.id]: { ...template, webhook: () => url } };
  const sender = (options.senders ?? projectSenders)(
    { ...config, templates: { [channel]: only } },
    env
  );
  await deliver(sender, {
    channel,
    template: template.id,
    props: (request.props ?? { ...template.preview }) as OutboundMessage['props'],
  });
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
  ios: { missing: string[]; environment: 'sandbox' | 'production' };
  android: { missing: string[] };
}

const has = (env: Env, name: string): boolean => (env[name] ?? '').trim() !== '';

/**
 * The environment a push is sent in. `ENVIRONMENT` unset means production to a deployed host, but
 * here a phone at hand, running a build from Xcode, whose token is a sandbox one. The relay is for
 * workerd, which has no HTTP/2; Node speaks to APNs itself.
 */
function pushEnv(env: Env): Env {
  const { APNS_RELAY_ORIGIN: _, ...rest } = env;
  return { ...rest, ENVIRONMENT: has(env, 'ENVIRONMENT') ? env.ENVIRONMENT : 'development' };
}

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

export async function pushStatus(
  config: unknown,
  env: Env,
  vapid: () => Promise<VapidKeys>
): Promise<PushStatus> {
  const project = projectConfig(config);
  const { apns, fcm } = project.push ?? {};
  const mode = pushEnv(env).ENVIRONMENT ?? 'development';
  const { keys, own } = await webKeys(project, env, vapid);
  const missing = (configured: boolean, entry: string, secret: string) => [
    ...(configured ? [] : [entry]),
    ...(has(env, secret) ? [] : [secret]),
  ];
  return {
    web: { publicKey: keys.publicKey, own },
    ios: {
      missing: missing(apns !== undefined, 'push.apns', 'APNS_PRIVATE_KEY_BASE64'),
      environment: apns?.environment?.[mode] ?? (mode === 'production' ? 'production' : 'sandbox'),
    },
    android: {
      missing: missing(fcm !== undefined, 'push.fcm', 'GOOGLE_APPLICATION_CREDENTIALS_BASE64'),
    },
  };
}

export interface PushRequest {
  key: string;
  props?: Record<string, unknown>;
  platform: Platform;
  /** A device token, or a browser's subscription as JSON. */
  token: string;
  /** The VAPID key the browser subscribed with: a push signed with another is refused by its service. */
  publicKey?: string;
}

export function parsePushRequest(body: string): PushRequest {
  const { rest, ...common } = parseBody(body);
  const platform = PLATFORMS.find((name) => name === rest.platform);
  if (platform === undefined) throw new TestSendError(400, 'expected web, ios or android');
  const token = typeof rest.token === 'string' ? rest.token.trim() : '';
  if (token === '') throw new TestSendError(400, 'expected the device token to send to');
  if (platform !== 'web') return { ...common, platform, token };
  if (typeof rest.publicKey !== 'string' || rest.publicKey === '') {
    throw new TestSendError(400, 'expected the key the browser subscribed with');
  }
  return { ...common, platform, token, publicKey: rest.publicKey };
}

export async function sendTestPush(options: {
  config: unknown;
  request: PushRequest;
  env: Env;
  vapid: () => Promise<VapidKeys>;
  senders?: SenderFactory;
}): Promise<{ platform: Platform; providerMessageId?: string }> {
  const { request, env, vapid } = options;
  const config = projectConfig(options.config);
  const template: PushTemplate = templateOf(
    config.templates?.push,
    isPushTemplate,
    'push',
    request.key
  );
  let sendEnv = pushEnv(env);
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
  const sender = (options.senders ?? projectSenders)(
    { ...config, templates: { push: { [template.id]: template } }, push },
    sendEnv
  );
  const sent = await deliver(sender, {
    channel: 'push',
    template: template.id,
    props: (request.props ?? { ...template.preview }) as OutboundMessage['props'],
    recipient: request.token,
    device: { token: request.token, platform: request.platform },
    topic: template.topic,
  });
  return { platform: request.platform, ...sent };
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

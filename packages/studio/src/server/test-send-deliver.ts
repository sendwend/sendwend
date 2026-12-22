import { randomUUID } from 'node:crypto';
import { type JourneyConfig, isConfig } from 'sendwend';
import { channelsFromConfig, createProviderCache, http2Fetch } from 'sendwend/node';
import { messageOf } from './http';
import { type Env, TestSendError, isValidationError } from './test-send-request';

/**
 * Test sends to Slack, Discord and a device, through the senders a deployed journey uses
 * (`channelsFromConfig`): the same rendering, the same request, the same reading of the answer.
 * Only who receives it is the studio's to say.
 */

type MessageSender = ReturnType<typeof channelsFromConfig>;
export type OutboundMessage = Parameters<MessageSender['send']>[0];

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

export const projectSenders: SenderFactory = (config, env, options) =>
  channelsFromConfig(config, env as unknown as Parameters<typeof channelsFromConfig>[1], {
    apnsFetch,
    providers,
    ...options,
  });

export function projectConfig(config: unknown): JourneyConfig {
  if (!isConfig(config)) throw new TestSendError(500, 'the project config did not load');
  return config;
}

/** By id, as the page keys its registries and the Worker renders. */
export function templateOf<T extends { id: string }>(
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
export async function deliver(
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
      messageOf(error),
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
export const OTHER_ENVIRONMENT: ReadonlySet<string> = new Set([
  'BadDeviceToken',
  'BadEnvironmentKeyInToken',
]);

/** A browser subscription that is no more: the page makes a new one and sends again. */
const DROPPED: ReadonlySet<string> = new Set(['Gone', 'NotFound', 'InvalidSubscription']);

/** A provider's reason, with what usually is behind the ones a test runs into. */
export function refusal(reason: string): string {
  const hint = HINTS[reason];
  return hint === undefined ? `not delivered: ${reason}` : `not delivered: ${reason}. ${hint}`;
}

const HINTS: Partial<Record<string, string>> = {
  UnknownWebhook: 'The webhook was deleted, or its URL is not complete.',
  no_service: 'The webhook was deleted or turned off.',
  BadDeviceToken: 'APNs does not know this token, in sandbox or in production.',
  DeviceTokenNotForTopic: 'The token is another app’s: check push.apns.topic.',
  Unregistered: 'The app was removed from the device, or the token is an old one.',
  UNREGISTERED: 'The app was removed from the device, or the token is an old one.',
  SENDER_ID_MISMATCH: 'The token belongs to another Firebase project.',
  INVALID_ARGUMENT: 'FCM did not accept the token.',
};

export const has = (env: Env, name: string): boolean => (env[name] ?? '').trim() !== '';

/**
 * The environment a test is sent in. `ENVIRONMENT` unset means production to a deployed host, but
 * here someone trying a template out: a webhook chosen by it is the test channel's, and a phone at
 * hand runs a build from Xcode, whose token is a sandbox one. The APNs relay is for workerd, which
 * has no HTTP/2; Node speaks to APNs itself.
 */
export function sendEnvOf(env: Env): Env {
  const { APNS_RELAY_ORIGIN: _, ...rest } = env;
  return { ...rest, ENVIRONMENT: has(env, 'ENVIRONMENT') ? env.ENVIRONMENT : 'development' };
}

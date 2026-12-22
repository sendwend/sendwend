import { createHash } from 'node:crypto';
import {
  type DiscordTemplate,
  type JourneyConfig,
  type SlackTemplate,
  isDiscordTemplate,
  isSlackTemplate,
} from 'sendwend';
import {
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

/** Test sends to Slack and Discord: the template's own webhook, or one given for this send. */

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

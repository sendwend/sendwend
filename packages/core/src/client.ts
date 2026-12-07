import type * as core from 'zod/v4/core';
import type {
  AllEvents,
  Contract,
  ContractIssue,
  ProfilePatch,
  Topic,
  ValidatedEvent,
} from './contract';
import { type SigV4Credentials, signRequest } from './sigv4';
import {
  type BatchResult,
  type DeployResult,
  type JourneyBatch,
  type MessageSubscriptions,
  type ProfileProps,
  SUBSCRIPTION_CHANNELS,
  type Subscriptions,
  type SubscriptionsPatch,
} from './wire';

/**
 * `@sendwend/core/client` (re-exported by `sendwend/client`) — the producer side of the ingest API,
 * for the service that knows what users do (an api server, a webhook handler). Plain fetch, zero
 * dependencies; supports both direct HTTP (`ingest`) and platform-agnostic durable queue delivery
 * (`queue`, with helpers for Cloudflare Queues and AWS SQS).
 */

/** Platform-agnostic queue transport: delivers a validated, stamped `JourneyBatch` to a queue. */
export type QueueSend = (batch: JourneyBatch) => Promise<unknown>;

/** The producer side of a Cloudflare Queue (structural subset of Cloudflare's `Queue` binding). */
export interface JourneyQueueBinding {
  send(body: JourneyBatch): Promise<unknown>;
}

/**
 * Builds a `QueueSend` transport over a Cloudflare Queues binding — either a direct binding or a
 * per-request getter (`cloudflareQueue(() => getContext<Env>().env.JOURNEY_QUEUE)`).
 */
export function cloudflareQueue(
  binding: JourneyQueueBinding | (() => JourneyQueueBinding)
): QueueSend {
  return (batch) => (typeof binding === 'function' ? binding() : binding).send(batch);
}

export type SqsCredentialProvider = () => SigV4Credentials | Promise<SigV4Credentials>;

export interface SqsQueueOptions {
  /** AWS region of the queue (e.g. `'us-east-1'`). */
  region: string;
  /** Full SQS queue URL (e.g. `'https://sqs.us-east-1.amazonaws.com/123456789012/my-queue'`). */
  queueUrl: string;
  /**
   * Fixed credentials or a provider called per send. Defaults to `AWS_ACCESS_KEY_ID`,
   * `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` from `process.env` (a Lambda execution role).
   */
  credentials?: SigV4Credentials | SqsCredentialProvider;
  /** FIFO queue message group id (defaults to `batch.userId ?? batch.visitorId ?? 'default'` for `.fifo` queues). */
  messageGroupId?: string | ((batch: JourneyBatch) => string);
  /** FIFO queue deduplication id builder (required for `.fifo` queues without content-based deduplication). */
  messageDeduplicationId?: (batch: JourneyBatch) => string;
  /** Override SQS endpoint (defaults to the queue URL's origin, e.g. for LocalStack). */
  endpoint?: string;
  /** Fetch implementation (defaults to global `fetch`). */
  fetch?: typeof fetch;
}

function sqsEnvironmentCredentials(): SigV4Credentials {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  const accessKeyId = env?.AWS_ACCESS_KEY_ID;
  const secretAccessKey = env?.AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(
      'sqsQueue: no credentials — pass `credentials`, or run where AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are set'
    );
  }
  const sessionToken = env.AWS_SESSION_TOKEN;
  return {
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
  };
}

/**
 * Builds a zero-dependency `QueueSend` transport over Amazon SQS (`SendMessage` JSON protocol,
 * SigV4 over WebCrypto). Works in AWS Lambda, Node and Cloudflare Workers without `@aws-sdk/client-sqs`.
 */
export function sqsQueue(options: SqsQueueOptions): QueueSend {
  const endpoint = (options.endpoint ?? new URL(options.queueUrl).origin).replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const fifo = options.queueUrl.endsWith('.fifo');

  const resolveCredentials = async (): Promise<SigV4Credentials> => {
    if (options.credentials === undefined) return sqsEnvironmentCredentials();
    return typeof options.credentials === 'function' ? options.credentials() : options.credentials;
  };

  return async (batch) => {
    const payload: Record<string, unknown> = {
      QueueUrl: options.queueUrl,
      MessageBody: JSON.stringify(batch),
    };
    if (options.messageGroupId !== undefined) {
      payload.MessageGroupId =
        typeof options.messageGroupId === 'function'
          ? options.messageGroupId(batch)
          : options.messageGroupId;
    } else if (fifo) {
      payload.MessageGroupId = batch.userId ?? batch.visitorId ?? 'default';
    }
    if (options.messageDeduplicationId !== undefined) {
      payload.MessageDeduplicationId = options.messageDeduplicationId(batch);
    }
    const body = JSON.stringify(payload);
    const url = `${endpoint}/`;
    const headers = await signRequest({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/x-amz-json-1.0',
        'x-amz-target': 'AmazonSQS.SendMessage',
      },
      body,
      credentials: await resolveCredentials(),
      region: options.region,
      service: 'sqs',
    });
    const response = await doFetch(url, { method: 'POST', headers, body });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`sqsQueue SendMessage failed (${response.status}): ${text}`);
    }
    return response.json().catch(() => ({}));
  };
}

export interface JourneyClientOptions<
  C extends Contract | undefined = undefined,
  Q extends QueueSend | undefined = undefined,
> {
  /**
   * The shared `defineContract(...)`: types `ingest` / `queue` (the event name picks the payload
   * type, the profile patch is the contract's), and checks both before anything is sent.
   */
  contract?: C;
  /** The journey host's origin, e.g. `https://workflow.example.com`. */
  origin: string;
  /** Its API_TOKEN, sent as a bearer; omit against an open local instance. */
  token?: string;
  /**
   * Per-request HTTP timeout in milliseconds (uses `AbortSignal.timeout`). Prevents a slow or
   * unreachable host from holding a request, webhook or `waitUntil` open indefinitely.
   */
  timeoutMs?: number;
  /**
   * Platform-agnostic durable queue transport (`cloudflareQueue(...)`, `sqsQueue(...)`, or any
   * `(batch: JourneyBatch) => Promise<unknown>`). Enables `client.queue(batch)`.
   */
  queue?: Q;
  /** Fetch implementation (defaults to the global one). */
  fetch?: typeof fetch;
}

export class JourneyClientError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    readonly body: string
  ) {
    super(`journey ${path} failed: ${status} ${body}`);
    this.name = 'JourneyClientError';
  }
}

/** A payload or profile patch the contract refuses — raised before the request, with the field paths. */
export class JourneyValidationError extends Error {
  constructor(
    readonly path: string,
    readonly event: string | undefined,
    readonly issues: ContractIssue[]
  ) {
    super(
      `journey ${path}${event === undefined ? '' : ` '${event}'`} refused by the contract: ${issues
        .map((i) => `${i.path || '(root)'} ${i.message}`)
        .join('; ')}`
    );
    this.name = 'JourneyValidationError';
  }
}

type EventsOf<C> =
  C extends Contract<infer E, core.$ZodObject, string, infer SE> ? AllEvents<E, SE> : never;
type IdentifyProps<C> = [C] extends [undefined]
  ? ProfileProps
  : C extends Contract<
        Record<string, core.$ZodObject>,
        infer P,
        string,
        Record<string, core.$ZodObject>
      >
    ? ProfilePatch<P>
    : never;

/** The topics the client's contract declares; any string without a contract. */
export type ClientTopic<C> = [C] extends [undefined] ? string : Topic<C>;

export type {
  BatchEvent,
  BatchResult,
  ChannelSubscriptions,
  ChannelSubscriptionsPatch,
  DeployResult,
  IdentifyResult,
  IngestResult,
  JourneyBatch,
  MessageOrigin,
  MessageSubscriptions,
  ProfileProps,
  SubscriptionChannel,
  Subscriptions,
  SubscriptionsPatch,
} from './wire';

/** Omit `payload` only when `{}` satisfies the event schema (no required fields). */
type PayloadField<P> = Record<string, never> extends P ? { payload?: P } : { payload: P };

/**
 * One event of a batch: with a contract, the name picks the payload type (omittable when the event
 * has no required fields), or pass a `ValidatedEvent` returned by `contract.parseEvent`.
 */
export type BatchEventInput<C> = [C] extends [undefined]
  ? { event: string; payload?: Record<string, unknown>; id?: string; ts?: number }
  : | {
        [K in keyof EventsOf<C> & string]: {
          event: K;
          id?: string;
          ts?: number;
        } & PayloadField<core.input<EventsOf<C>[K]>>;
      }[keyof EventsOf<C> & string]
    | (ValidatedEvent<C> & { id?: string; ts?: number });

/**
 * Who a report or device is about: a signed-in user, or a visitor before sign-in (a stable id for
 * one client, renewed when a user signs out). Naming both says this visitor is this user: what the
 * engine knows of the visitor moves to the user, once.
 */
export type JourneyIdentity =
  | { userId: string; visitorId?: string | undefined }
  | { userId?: undefined; visitorId: string };

/** What the profile now says and what they just did, as one report. */
export type BatchInput<C> = JourneyIdentity & {
  /** Merged before the first event: a journey the events start finds this recipient. */
  profile?: IdentifyProps<C>;
  events?: readonly BatchEventInput<C>[];
};

/**
 * The batch as it travels: checked against the contract, with the time and the event ids and
 * timestamps fixed here, so every redelivery is the same report.
 */
function prepareBatch<C extends Contract | undefined>(
  contract: C,
  input: BatchInput<C>
): JourneyBatch {
  const { userId, visitorId, profile, events } = input as {
    userId?: string;
    visitorId?: string;
    profile?: ProfileProps;
    events?: readonly {
      event: string;
      payload?: Record<string, unknown>;
      id?: string;
      ts?: number;
    }[];
  };
  let validatedProfile = profile;
  let validatedEvents = events;
  if (contract !== undefined) {
    if (profile !== undefined) {
      const result = contract.parseProfilePatch(profile);
      if (!result.ok) throw new JourneyValidationError('/ingest', undefined, result.issues);
      validatedProfile = result.data as ProfileProps;
    }
    if (events !== undefined) {
      const checked: {
        event: string;
        payload?: Record<string, unknown>;
        id?: string;
        ts?: number;
      }[] = [];
      for (const entry of events) {
        const rawPayload = entry.payload ?? {};
        const result = contract.parseEvent(entry.event, rawPayload);
        if (!result.ok) throw new JourneyValidationError('/ingest', entry.event, result.issues);
        checked.push({
          event: entry.event,
          payload: result.data,
          ...(entry.id === undefined ? {} : { id: entry.id }),
          ...(entry.ts === undefined ? {} : { ts: entry.ts }),
        });
      }
      validatedEvents = checked;
    }
  }
  const now = Date.now();
  return {
    ...(userId === undefined ? {} : { userId }),
    ...(visitorId === undefined ? {} : { visitorId }),
    ...(validatedProfile === undefined ? {} : { profile: validatedProfile, at: now }),
    ...(validatedEvents === undefined
      ? {}
      : {
          events: validatedEvents.map((e) => ({
            event: e.event,
            payload: e.payload ?? {},
            id: e.id ?? crypto.randomUUID(),
            ts: e.ts ?? now,
          })),
        }),
  };
}

export class JourneyClient<
  C extends Contract | undefined = undefined,
  Q extends QueueSend | undefined = undefined,
> {
  constructor(private readonly options: JourneyClientOptions<C, Q>) {}

  /**
   * Direct synchronous HTTP ingest (`POST /ingest`): merges the visitor (if both ids), merges the
   * profile, then ingests each event in order. Use when the caller must observe failures directly
   * (e.g. a Stripe webhook that retries on 5xx). For durable async delivery, use `queue()`.
   */
  async ingest(input: BatchInput<C>): Promise<BatchResult> {
    return this.post<BatchResult>('/ingest', prepareBatch(this.options.contract as C, input));
  }

  /**
   * Durable asynchronous ingest through the configured queue transport (`cloudflareQueue`,
   * `sqsQueue`, or any custom `(batch) => Promise<unknown>`). Validates against the contract and
   * stamps event ids / timestamps before enqueuing so redeliveries stay idempotent.
   */
  async queue(this: JourneyClient<C, QueueSend>, input: BatchInput<C>): Promise<void> {
    const send = this.options.queue;
    if (send === undefined) {
      throw new Error(
        'JourneyClient.queue(): no queue transport configured — pass `queue` in JourneyClientOptions'
      );
    }
    await send(prepareBatch(this.options.contract as C, input));
  }

  /** Register or claim a push token for whoever holds the device now. */
  registerDevice(
    device: JourneyIdentity & {
      deviceId?: string;
      token: string;
      platform: 'ios' | 'android' | 'web';
    }
  ): Promise<{ ok: true; woke: number }> {
    return this.post('/devices', device);
  }

  /** Report a journey push tapped open (recorded as a human open on the copy). */
  messageOpened(userId: string, messageId: string): Promise<{ ok: true; recorded: boolean }> {
    return this.post('/messages/opened', { userId, messageId });
  }

  /** Erase everything the engine holds for a deleted user and stop their running journeys. */
  forgetUser(userId: string): Promise<{ ok: true; erased: boolean; pending: string[] }> {
    return this.post('/users/forget', { userId });
  }

  /** `forgetUser` for a visitor who never signed in. */
  forgetVisitor(visitorId: string): Promise<{ ok: true; erased: boolean; pending: string[] }> {
    return this.post('/users/forget', { visitorId });
  }

  /** The user signed out on that device: the token stays registered, bound to nobody. */
  unbindDevice(token: string): Promise<{ ok: true; woke: number }> {
    return this.post('/devices/unbind', { token });
  }

  /** Forget a push token for good (an uninstall or a replaced token). */
  removeDevice(token: string): Promise<{ ok: true; woke: number }> {
    return this.post('/devices/remove', { token });
  }

  /** Return the user's subscriptions (topic × channel + channel-wide). */
  getSubscriptions(userId: string): Promise<Subscriptions<ClientTopic<C>>> {
    return this.request('GET', subscriptionsPath(userId));
  }

  /** Patch the user's subscriptions (only what the patch names changes). */
  setSubscriptions(
    userId: string,
    patch: SubscriptionsPatch<ClientTopic<C>>
  ): Promise<Subscriptions<ClientTopic<C>>> {
    const refused = this.undeclaredTopics(patch);
    if (refused !== undefined) return Promise.reject(refused);
    return this.request('PUT', subscriptionsPath(userId), patch);
  }

  /** `getSubscriptions` for the recipient of one message copy (preference page without sign-in). */
  getSubscriptionsByMessage(messageId: string): Promise<MessageSubscriptions<ClientTopic<C>>> {
    return this.request('GET', subscriptionsByMessagePath(messageId));
  }

  /** `setSubscriptions` for the recipient of one message copy. */
  setSubscriptionsByMessage(
    messageId: string,
    patch: SubscriptionsPatch<ClientTopic<C>>
  ): Promise<MessageSubscriptions<ClientTopic<C>>> {
    const refused = this.undeclaredTopics(patch);
    if (refused !== undefined) return Promise.reject(refused);
    return this.request('PUT', subscriptionsByMessagePath(messageId), patch);
  }

  private undeclaredTopics(
    patch: SubscriptionsPatch<ClientTopic<C>>
  ): JourneyValidationError | undefined {
    const contract = this.options.contract;
    if (contract === undefined) return undefined;
    const issues: ContractIssue[] = [];
    for (const channel of SUBSCRIPTION_CHANNELS) {
      for (const topic of Object.keys(patch[channel]?.topics ?? {})) {
        if (contract.topics.includes(topic)) continue;
        issues.push({ path: `${channel}.topics.${topic}`, message: 'not a declared topic' });
      }
    }
    return issues.length > 0
      ? new JourneyValidationError('/subscriptions', undefined, issues)
      : undefined;
  }

  /** Deploy a compiled bundle (BundleIR). */
  deploy(bundle: unknown): Promise<DeployResult> {
    return this.post<DeployResult>('/deploy', bundle);
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.options.token !== undefined) headers.authorization = `Bearer ${this.options.token}`;
    const doFetch = this.options.fetch ?? fetch;
    const timeoutMs = this.options.timeoutMs;
    const signal = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    const response = await doFetch(`${this.options.origin.replace(/\/$/, '')}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) throw new JourneyClientError(path, response.status, await response.text());
    return (await response.json()) as T;
  }
}

const subscriptionsPath = (userId: string) => `/subscriptions/${encodeURIComponent(userId)}`;
const subscriptionsByMessagePath = (messageId: string) =>
  `/subscriptions/by-message/${encodeURIComponent(messageId)}`;

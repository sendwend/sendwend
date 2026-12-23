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
  MAX_SUBSCRIPTION_ENTRIES,
  type MessageSubscriptions,
  type ProfileProps,
  SUBSCRIPTION_CHANNELS,
  type SubscribeEntry,
  type SubscriptionChangeResult,
  type Subscriptions,
  type SubscriptionsPatch,
  type UnsubscribeEntry,
} from './wire';

/**
 * `@sendwend/core/client` (re-exported by `sendwend/client`) — the producer side of the ingest API,
 * for the service that knows what users do (an api server, a webhook handler). Plain fetch, zero
 * dependencies; supports both direct HTTP (`ingest`) and platform-agnostic durable queue delivery
 * (`queue`, with helpers for Cloudflare Queues and AWS SQS).
 */

/**
 * Platform-agnostic queue transport: delivers one validated, stamped `JourneyBatch` to a queue.
 * With a plain function, `queue([...])` calls it once per batch, in order.
 */
export type QueueSend = (batch: JourneyBatch) => Promise<unknown>;

/**
 * A transport that can also deliver several batches with the platform's native batch send
 * (`cloudflareQueue` and `sqsQueue` return one). `queue([...])` uses `sendMany` when present.
 */
export interface BatchQueueSend extends QueueSend {
  sendMany(batches: readonly JourneyBatch[]): Promise<unknown>;
}

/**
 * `queue([...])` sent some batches and not others. `failed` holds the batches not confirmed sent,
 * already validated and stamped: resend them through the transport (`sendMany` on the built-in
 * ones) to keep their event ids, so the retry cannot duplicate events.
 */
export class JourneyQueueError extends Error {
  constructor(
    message: string,
    readonly failed: readonly JourneyBatch[],
    readonly cause?: unknown
  ) {
    super(message);
    this.name = 'JourneyQueueError';
  }
}

/** How far ahead of the host's clock an `at` may be: clock skew, as the host allows it. */
const TS_FUTURE_TOLERANCE_MS = 5 * 60_000;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Splits items into chunks of at most `maxCount` entries and `maxBytes` bytes in total (each item
 * counted by `size`). An item larger than `maxBytes` on its own gets a chunk to itself, so the
 * platform reports its size limit rather than this code hiding it.
 */
function chunkBySize<T>(
  items: readonly T[],
  size: (item: T) => number,
  maxCount: number,
  maxBytes: number
): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;
  for (const item of items) {
    const bytes = size(item);
    if (current.length > 0 && (current.length >= maxCount || currentBytes + bytes > maxBytes)) {
      chunks.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += bytes;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Sends `chunks` one after another; on the first failure throws a `JourneyQueueError` whose
 * `failed` holds that chunk and every chunk after it.
 */
async function sendChunks(
  name: string,
  chunks: readonly (readonly JourneyBatch[])[],
  send: (chunk: readonly JourneyBatch[]) => Promise<void>
): Promise<void> {
  for (let i = 0; i < chunks.length; i++) {
    try {
      await send(chunks[i]);
    } catch (error) {
      if (error instanceof JourneyQueueError) {
        throw new JourneyQueueError(
          error.message,
          [...error.failed, ...chunks.slice(i + 1).flat()],
          error.cause
        );
      }
      throw new JourneyQueueError(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
        chunks.slice(i).flat(),
        error
      );
    }
  }
}

/** The producer side of a Cloudflare Queue (structural subset of Cloudflare's `Queue` binding). */
export interface JourneyQueueBinding {
  send(body: JourneyBatch): Promise<unknown>;
  /** Cloudflare's native batch send; used by `queue([...])` when present. */
  sendBatch?(messages: Iterable<{ body: JourneyBatch }>): Promise<unknown>;
}

/** Cloudflare Queues `sendBatch` limits: 100 messages and 256 KB (1 KB = 1000 bytes) per call. */
const CLOUDFLARE_BATCH_MAX_MESSAGES = 100;
const CLOUDFLARE_BATCH_MAX_BYTES = 256_000;
/** Cloudflare counts about 100 bytes of metadata per message toward the batch size. */
const CLOUDFLARE_MESSAGE_OVERHEAD = 100;

/**
 * Builds a `QueueSend` transport over a Cloudflare Queues binding — either a direct binding or a
 * per-request getter (`cloudflareQueue(() => getContext<Env>().env.JOURNEY_QUEUE)`). Several
 * batches go out through `sendBatch`, split into calls of at most 100 messages and 256 KB.
 */
export function cloudflareQueue(
  binding: JourneyQueueBinding | (() => JourneyQueueBinding)
): BatchQueueSend {
  const resolve = () => (typeof binding === 'function' ? binding() : binding);
  const send = ((batch) => resolve().send(batch)) as BatchQueueSend;
  send.sendMany = async (batches) => {
    const queue = resolve();
    if (queue.sendBatch === undefined) {
      await sendChunks(
        'cloudflareQueue send',
        batches.map((b) => [b]),
        async ([b]) => {
          await queue.send(b);
        }
      );
      return;
    }
    const chunks = chunkBySize(
      batches,
      (b) => byteLength(JSON.stringify(b)) + CLOUDFLARE_MESSAGE_OVERHEAD,
      CLOUDFLARE_BATCH_MAX_MESSAGES,
      CLOUDFLARE_BATCH_MAX_BYTES
    );
    await sendChunks('cloudflareQueue sendBatch', chunks, async (chunk) => {
      await queue.sendBatch?.(chunk.map((body) => ({ body })));
    });
  };
  return send;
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
 * SQS `SendMessageBatch` limits: 10 entries per call, and the message bodies together within the
 * payload limit. AWS raised that limit from 256 KiB to 1 MiB, but not every region or endpoint
 * (China regions, LocalStack) has followed, and an oversized batch fails the whole call, so chunks
 * stay within 256 KiB everywhere; a single larger message still goes alone in its own call.
 */
const SQS_BATCH_MAX_ENTRIES = 10;
const SQS_BATCH_MAX_BYTES = 262_144;

/**
 * Builds a zero-dependency `QueueSend` transport over Amazon SQS (`SendMessage` JSON protocol,
 * SigV4 over WebCrypto). Works in AWS Lambda, Node and Cloudflare Workers without `@aws-sdk/client-sqs`.
 * Several batches go out through `SendMessageBatch`, split into calls of at most 10 entries and
 * 256 KiB; an entry SQS refuses fails the call with a `JourneyQueueError` naming what was not sent.
 */
export function sqsQueue(options: SqsQueueOptions): BatchQueueSend {
  const endpoint = (options.endpoint ?? new URL(options.queueUrl).origin).replace(/\/$/, '');
  const doFetch = options.fetch ?? fetch;
  const fifo = options.queueUrl.endsWith('.fifo');

  const resolveCredentials = async (): Promise<SigV4Credentials> => {
    if (options.credentials === undefined) return sqsEnvironmentCredentials();
    return typeof options.credentials === 'function' ? options.credentials() : options.credentials;
  };

  /** The per-message fields of `SendMessage` and of each `SendMessageBatch` entry. */
  const messageFields = (batch: JourneyBatch, body: string): Record<string, unknown> => {
    const fields: Record<string, unknown> = { MessageBody: body };
    if (options.messageGroupId !== undefined) {
      fields.MessageGroupId =
        typeof options.messageGroupId === 'function'
          ? options.messageGroupId(batch)
          : options.messageGroupId;
    } else if (fifo) {
      fields.MessageGroupId = batch.userId ?? batch.visitorId ?? 'default';
    }
    if (options.messageDeduplicationId !== undefined) {
      fields.MessageDeduplicationId = options.messageDeduplicationId(batch);
    }
    return fields;
  };

  const call = async (action: string, payload: Record<string, unknown>): Promise<unknown> => {
    const body = JSON.stringify(payload);
    const url = `${endpoint}/`;
    const headers = await signRequest({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/x-amz-json-1.0',
        'x-amz-target': `AmazonSQS.${action}`,
      },
      body,
      credentials: await resolveCredentials(),
      region: options.region,
      service: 'sqs',
    });
    const response = await doFetch(url, { method: 'POST', headers, body });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`sqsQueue ${action} failed (${response.status}): ${text}`);
    }
    return response.json().catch(() => ({}));
  };

  const send = ((batch) =>
    call('SendMessage', {
      QueueUrl: options.queueUrl,
      ...messageFields(batch, JSON.stringify(batch)),
    })) as BatchQueueSend;

  send.sendMany = async (batches) => {
    const entries = batches.map((batch) => ({ batch, body: JSON.stringify(batch) }));
    const chunks = chunkBySize(
      entries,
      (e) => byteLength(e.body),
      SQS_BATCH_MAX_ENTRIES,
      SQS_BATCH_MAX_BYTES
    );
    await sendChunks(
      'sqsQueue SendMessageBatch',
      chunks.map((chunk) => chunk.map((e) => e.batch)),
      async (chunk) => {
        const result = (await call('SendMessageBatch', {
          QueueUrl: options.queueUrl,
          Entries: chunk.map((batch, i) => ({
            Id: String(i),
            ...messageFields(batch, JSON.stringify(batch)),
          })),
        })) as { Failed?: { Id: string; Code?: string; Message?: string }[] };
        const failed = result.Failed ?? [];
        if (failed.length > 0) {
          throw new JourneyQueueError(
            `sqsQueue SendMessageBatch: ${failed.length} of ${chunk.length} entries failed: ${failed
              .map((f) => `${f.Code ?? 'error'}${f.Message ? ` (${f.Message})` : ''}`)
              .join('; ')}`,
            failed.flatMap((f) => chunk.slice(Number(f.Id), Number(f.Id) + 1))
          );
        }
      }
    );
  };

  return send;
}

export interface JourneyClientOptions<
  C extends Contract | undefined = undefined,
  Q extends QueueSend | undefined = undefined,
  R extends ClientTemplates | undefined = undefined,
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
   * `(batch: JourneyBatch) => Promise<unknown>`). Enables `client.queue(batch)` and
   * `client.queue([batch, ...])`.
   */
  queue?: Q;
  /**
   * The host's template registry (the config's `templates`), for the types of
   * `messages.sendEmail` / `messages.sendPush`: only a transactional template's id is accepted, with
   * its props. Never read at runtime, so a service that should not bundle the templates passes
   * `templateTypes<typeof templates>()` instead. Left out, any id and props compile.
   */
  templates?: R;
  /**
   * How `messages.sendEmail` / `sendPush` retry a request that failed on the way (the host
   * unreachable, a timeout, a 5xx) or that the provider failed past the host's own retries. Every
   * retry carries the same `Idempotency-Key` (one is made when the call passes none), so a retry
   * never sends a copy twice.
   */
  retry?: TransactionalRetry;
  /** Fetch implementation (defaults to the global one). */
  fetch?: typeof fetch;
}

/** What `templates` takes: a registry by channel, as the config's `templates` is. */
export interface ClientTemplates {
  readonly email?: Readonly<Record<string, unknown>> | undefined;
  readonly push?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The registry's type alone, for `JourneyClientOptions.templates` when the templates must not be
 * bundled: `templates: templateTypes<typeof templates>()` (import them with `import type`).
 * Returns undefined.
 */
export function templateTypes<R extends ClientTemplates>(): R {
  return undefined as unknown as R;
}

type TransactionalChannel = 'email' | 'push';

/** The registry's transactional templates on a channel: the ones whose topic is null. */
type TransactionalOf<R, K extends TransactionalChannel> = R extends {
  readonly [P in K]?: infer E;
}
  ? Extract<NonNullable<E>[keyof NonNullable<E>], { readonly topic: null; readonly id: string }>
  : never;

/** A template's literal id; a template typed with a wide `string` id cannot be named. */
type LiteralId<X> = X extends { readonly id: infer Id extends string }
  ? string extends Id
    ? never
    : Id
  : never;

/** The ids `messages.sendEmail` / `sendPush` accept: any string without `templates`. */
export type TransactionalId<R, K extends TransactionalChannel> = [R] extends [undefined]
  ? string
  : LiteralId<TransactionalOf<R, K>>;

/** The props of the template `Id`, as the caller writes them. */
export type TransactionalProps<R, K extends TransactionalChannel, Id> = [R] extends [undefined]
  ? Record<string, unknown>
  : Extract<TransactionalOf<R, K>, { readonly id: Id }> extends {
        readonly props: infer S extends core.$ZodType;
      }
    ? core.input<S>
    : never;

/** Omit `props` only when `{}` satisfies the template's props (no required field). */
type PropsField<P> = Record<string, never> extends P ? { props?: P } : { props: P };

interface TransactionalOptions {
  /**
   * Sent as the `Idempotency-Key` header: a request repeated with the same key sends nothing
   * again and answers with the first one's copies. The client's own retries reuse it (and make
   * one when none is given); pass one built from your own record (the order id of a receipt, the
   * id of a sign-in attempt) so that your retries, after a crash or from a queue, are safe too.
   */
  idempotencyKey?: string;
  /** Names the call site in the message log (`sign_in`, `checkout`); the template id by default. */
  tag?: string;
}

export type SendEmailOptions<P> = PropsField<P> &
  TransactionalOptions & {
    /**
     * Whom the copy belongs to: their timeline and message log show it, and `forgetUser` erases
     * it. Leave it out when there is no user yet (a sign-up code): the copy then belongs to the
     * address alone, and stays off the timeline of whoever signs up with it.
     */
    userId?: string;
    /**
     * Where the email goes. Always the caller's: the profile's address is never read, so a
     * sign-up's `ingest` still on its way, or an address just changed, cannot misdirect it.
     */
    email: string;
  };

export type SendPushOptions<P> = PropsField<P> &
  TransactionalOptions & {
    /** Every device registered to the user gets a copy. */
    userId: string;
  };

/** One copy a transactional request sent. */
export interface TransactionalCopy {
  messageId: string;
  /**
   * `sent`: the provider took it. `undelivered`: settled without delivery, under `reason`
   * (`no_device`, `no_answer`, or the provider's refusal). `pending`: an earlier
   * attempt handed it over and never heard back.
   */
  status: 'sent' | 'undelivered' | 'pending';
  reason?: string;
}

export interface TransactionalResult {
  /** True when an earlier request with the same idempotency key had already sent it. */
  replayed: boolean;
  messages: TransactionalCopy[];
}

/** Why a transactional request sent nothing it can report: refused, or failing past the retries. */
export interface TransactionalError {
  /**
   * The host's code: `invalid_request`, `invalid_props`, `invalid_idempotency_key`,
   * `template_not_found`, `template_not_transactional`, `idempotency_key_reused`,
   * `idempotency_key_in_flight`, `recipient_erased`, `provider_unavailable`. Or, when no answer
   * came: `network_error` (the host could not be reached), `timeout` (no answer within
   * `timeoutMs`), `invalid_response` (the answer was not one); `http_<status>` for an answer
   * without a code (a proxy's error page).
   */
  code: string;
  message: string;
  /** The HTTP status; undefined when no answer came. */
  status: number | undefined;
}

/**
 * What `messages.sendEmail` / `sendPush` resolve to: `data` or `error`, never both. They never
 * throw. What each copy became (sent, or undelivered under a reason) is in `data.messages`.
 */
export type TransactionalResponse =
  | { data: TransactionalResult; error?: undefined }
  | { data?: undefined; error: TransactionalError };

/** How the client retries a transactional request the host could not finish. */
export interface TransactionalRetry {
  /** Retries after the first attempt: 2 by default, 0 for none. */
  retries?: number;
  /** The wait before the first retry, tripled before each next one: 500 ms by default. */
  delayMs?: number;
}

/** A failure the same request, under the same key, can get past. */
const retryable = (error: TransactionalError): boolean =>
  error.code === 'provider_unavailable' ||
  error.code === 'idempotency_key_in_flight' ||
  error.code === 'network_error' ||
  error.code === 'timeout' ||
  error.code === 'invalid_response' ||
  (error.code.startsWith('http_') &&
    error.status !== undefined &&
    (error.status === 429 || error.status >= 500));

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** `JourneyClient.messages`: messages sent by API, outside any journey, and their opens. */
export interface JourneyMessages<R = undefined> {
  /**
   * Send a transactional email now (`POST /messages/email`): a sign-in code, a receipt. Only a
   * template declared `transactional: true` is accepted; opt-outs never hold it back. Never
   * throws: see `TransactionalResponse`.
   */
  sendEmail<const Id extends TransactionalId<R, 'email'>>(
    template: Id,
    options: SendEmailOptions<TransactionalProps<R, 'email', Id>>
  ): Promise<TransactionalResponse>;
  /** Send a transactional push now (`POST /messages/push`), one copy per registered device. */
  sendPush<const Id extends TransactionalId<R, 'push'>>(
    template: Id,
    options: SendPushOptions<TransactionalProps<R, 'push', Id>>
  ): Promise<TransactionalResponse>;
  /** Report a push tapped open (recorded as a human open on the copy). */
  opened(userId: string, messageId: string): Promise<{ ok: true; recorded: boolean }>;
}

export class JourneyClientError extends Error {
  /**
   * The refusal's code, when the host gave one (`template_not_transactional`,
   * `idempotency_key_in_flight`, `provider_unavailable`, ...).
   */
  readonly code: string | undefined;

  constructor(
    readonly path: string,
    readonly status: number,
    readonly body: string
  ) {
    super(`journey ${path} failed: ${status} ${body}`);
    this.name = 'JourneyClientError';
    this.code = codeOf(body);
  }
}

function codeOf(body: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { code } = parsed as { code?: unknown };
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

/** A payload or profile patch the contract refuses — raised before the request, with the field paths. */
export class JourneyValidationError extends Error {
  constructor(
    readonly path: string,
    readonly event: string | undefined,
    readonly issues: ContractIssue[],
    /** With `queue([...])`: the position of the refused batch in the array. */
    readonly index?: number
  ) {
    super(
      `journey ${path}${event === undefined ? '' : ` '${event}'`}${
        index === undefined ? '' : ` (batch ${index})`
      } refused by the contract: ${issues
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
  MessageSubscriptionEntry,
  MessageSubscriptions,
  ProfileProps,
  SubscribeEntry,
  SubscriptionChangeResult,
  SubscriptionChannel,
  Subscriptions,
  SubscriptionsPatch,
  UnsubscribeEntry,
  UnsubscribedAt,
  UserSubscriptionEntry,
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

/**
 * Sends already prepared batches: through the transport's `sendMany` when it has one, otherwise
 * one call per batch, in order. A failure names what was not sent (`JourneyQueueError.failed`).
 */
async function enqueue(send: QueueSend, batches: readonly JourneyBatch[]): Promise<void> {
  if (batches.length === 0) return;
  if ('sendMany' in send && typeof send.sendMany === 'function') {
    await (send as BatchQueueSend).sendMany(batches);
    return;
  }
  await sendChunks(
    'queue',
    batches.map((b) => [b]),
    async ([b]) => {
      await send(b);
    }
  );
}

/** What `devices.register` takes: whose device, its push token, and its platform. */
export type DeviceRegistration = JourneyIdentity & {
  /** The device's own stable id, if the app has one. */
  deviceId?: string;
  token: string;
  platform: 'ios' | 'android' | 'web';
};

/** `JourneyClient.devices`: where pushes go. */
export interface JourneyDevices {
  /** Register or claim a push token for whoever holds the device now (`POST /devices`). */
  register(device: DeviceRegistration): Promise<{ ok: true; woke: number }>;
  /** The user signed out on that device: the token stays registered, bound to nobody. */
  unbind(token: string): Promise<{ ok: true; woke: number }>;
  /** Forget a push token for good (an uninstall or a replaced token). */
  remove(token: string): Promise<{ ok: true; woke: number }>;
}

/** Where one launch of a broadcast stands. */
export interface BroadcastRunStatus {
  /** When it starts, or started (ISO 8601). */
  at: string;
  status: 'scheduled' | 'sending' | 'done' | 'canceled' | 'missed';
  /** Journeys started so far. */
  entered: number;
  /** When its fan-out ended (ISO 8601). */
  finishedAt?: string;
}

/** A broadcast request's answer: what it did, or why not (the same shape as a transactional one). */
export type BroadcastResponse<T> =
  | { data: T; error?: undefined }
  | { data?: undefined; error: TransactionalError };

/**
 * `JourneyClient.broadcasts`: the `broadcast()` definitions, launched by a person. Their
 * content and audience are in the code; these say when. Every answer is `{ data }` or `{ error }`:
 * `broadcast_not_found`, `audience_changed` (preview again), `broadcast_running` (one launch at a
 * time), `broadcast_changed` (deployed again since the preview: preview again),
 * `launch_time_taken` (an earlier launch had that time), `invalid_request` (an `at` in the past),
 * `no_launch_under_way`, or the transport's codes.
 */
export interface JourneyBroadcasts {
  /** How many people a launch now would reach (`POST /broadcasts/:id/preview`). */
  preview(id: string): Promise<BroadcastResponse<{ id: string; audience: number }>>;
  /**
   * Launch it, now or at `at` (at most 90 days ahead). `confirm` is the audience the preview
   * gave: the launch is refused (`audience_changed`) when the audience now differs from it by
   * more than a tenth.
   */
  launch(
    id: string,
    options: { confirm: number; at?: Date | string | number }
  ): Promise<BroadcastResponse<{ id: string; audience: number; run: BroadcastRunStatus }>>;
  /** Every launch, latest first (`GET /broadcasts/:id`). */
  get(id: string): Promise<BroadcastResponse<{ id: string; runs: BroadcastRunStatus[] }>>;
  /** Stop the launch that is scheduled or sending; journeys already started run on. */
  cancel(id: string): Promise<BroadcastResponse<{ id: string; run: BroadcastRunStatus }>>;
}

/** `JourneyClient.subscriptions`: whether the user wants a channel, or a topic on it. */
export interface JourneySubscriptions<T extends string = string> {
  /** The user's subscriptions, topic × channel plus channel-wide (`GET /subscriptions/:userId`). */
  get(userId: string): Promise<Subscriptions<T>>;
  /** The same, for the recipient of one copy, with the copy's channel and topic. */
  get(target: { messageId: string }): Promise<MessageSubscriptions<T>>;
  /**
   * Opt out: a user's whole channel, one topic on it, or the topic of the copy a page was opened
   * from. One entry or an array (an import), checked whole before anything is sent. `at` keeps
   * the date another system recorded. Never subscribes anyone: an entry already opted out stays.
   */
  unsubscribe(
    entries: UnsubscribeEntry<T> | readonly UnsubscribeEntry<T>[]
  ): Promise<SubscriptionChangeResult>;
  /**
   * Opt back in. Without a topic every opt-out on the channel goes, so every topic arrives
   * again; with one, that topic arrives (under a whole-channel opt-out, the other topics stay off).
   */
  subscribe(
    entries: SubscribeEntry<T> | readonly SubscribeEntry<T>[]
  ): Promise<SubscriptionChangeResult>;
}

export class JourneyClient<
  C extends Contract | undefined = undefined,
  Q extends QueueSend | undefined = undefined,
  R extends ClientTemplates | undefined = undefined,
> {
  /**
   * Where messages go: the push tokens of a user's devices. An email address is the profile's;
   * a device is registered here. Whether the user wants a channel is `subscriptions`' business:
   * a device that comes or goes never changes an opt-out.
   */
  readonly devices: JourneyDevices;

  /**
   * Whether the user wants a channel, or a topic on it: one read and two writes. `unsubscribe`
   * only ever stops mail (an import, an unsubscribe button cannot send to anyone again);
   * `subscribe` is the way back.
   */
  readonly subscriptions: JourneySubscriptions<ClientTopic<C>>;

  /**
   * Messages sent by API, outside any journey: `sendEmail` / `sendPush` for a transactional
   * template, `opened` for a push tapped open.
   */
  readonly messages: JourneyMessages<R>;

  /** Sends to an audience (`broadcast()`): preview, launch, follow, cancel. */
  readonly broadcasts: JourneyBroadcasts;

  constructor(private readonly options: JourneyClientOptions<C, Q, R>) {
    this.messages = {
      sendEmail: (template, options) => this.sendTransactional('email', template, options),
      sendPush: (template, options) => this.sendTransactional('push', template, options),
      opened: (userId, messageId) => this.post('/messages/opened', { userId, messageId }),
    };
    const path = (id: string, action = '') =>
      `/broadcasts/${encodeURIComponent(id)}${action === '' ? '' : `/${action}`}`;
    this.broadcasts = {
      preview: (id) => this.answer('POST', path(id, 'preview'), {}),
      launch: (id, { confirm, at }) =>
        this.answer('POST', path(id, 'launch'), {
          confirm,
          ...(at === undefined ? {} : { at: at instanceof Date ? at.toISOString() : at }),
        }),
      get: (id) => this.answer('GET', path(id)),
      cancel: (id) => this.answer('POST', path(id, 'cancel'), {}),
    };
    this.devices = {
      register: (device) => this.post('/devices', device),
      unbind: (token) => this.post('/devices/unbind', { token }),
      remove: (token) => this.post('/devices/remove', { token }),
    };
    const get = ((target: string | { messageId: string }) =>
      typeof target === 'string'
        ? this.request('GET', subscriptionsPath(target))
        : this.request(
            'GET',
            subscriptionsByMessagePath(target.messageId)
          )) as JourneySubscriptions<ClientTopic<C>>['get'];
    this.subscriptions = {
      get,
      unsubscribe: (entries) => this.changeSubscriptions('unsubscribe', entries),
      subscribe: (entries) => this.changeSubscriptions('subscribe', entries),
    };
  }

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
   *
   * Pass one batch (one person: their profile patch and any number of their events), or an array
   * of batches (many people at once, e.g. a backfill or a fan-out). Every batch in an array is
   * validated before anything is sent; then they go out with the transport's native batch send
   * (`sendBatch` on Cloudflare, `SendMessageBatch` on SQS), split to fit the platform's limits.
   * Each batch is still its own queue message and is consumed exactly as if sent alone.
   */
  async queue(
    this: JourneyClient<C, QueueSend, R>,
    input: BatchInput<C> | readonly BatchInput<C>[]
  ): Promise<void> {
    const send = this.options.queue;
    if (send === undefined) {
      throw new Error(
        'JourneyClient.queue(): no queue transport configured — pass `queue` in JourneyClientOptions'
      );
    }
    const contract = this.options.contract as C;
    if (!Array.isArray(input)) {
      await send(prepareBatch(contract, input as BatchInput<C>));
      return;
    }
    const batches = (input as readonly BatchInput<C>[]).map((entry, index) => {
      try {
        return prepareBatch(contract, entry);
      } catch (error) {
        if (error instanceof JourneyValidationError) {
          throw new JourneyValidationError(error.path, error.event, error.issues, index);
        }
        throw error;
      }
    });
    await enqueue(send, batches);
  }

  /**
   * Register or claim a push token for whoever holds the device now.
   * @deprecated Use `devices.register`; removed in 15.0.
   */
  registerDevice(
    device: JourneyIdentity & {
      deviceId?: string;
      token: string;
      platform: 'ios' | 'android' | 'web';
    }
  ): Promise<{ ok: true; woke: number }> {
    return this.post('/devices', device);
  }

  /**
   * Report a journey push tapped open (recorded as a human open on the copy).
   * @deprecated Use `messages.opened`; removed in 15.0.
   */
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

  /**
   * The user signed out on that device: the token stays registered, bound to nobody.
   * @deprecated Use `devices.unbind`; removed in 15.0.
   */
  unbindDevice(token: string): Promise<{ ok: true; woke: number }> {
    return this.post('/devices/unbind', { token });
  }

  /**
   * Forget a push token for good (an uninstall or a replaced token).
   * @deprecated Use `devices.remove`; removed in 15.0.
   */
  removeDevice(token: string): Promise<{ ok: true; woke: number }> {
    return this.post('/devices/remove', { token });
  }

  /**
   * Return the user's subscriptions (topic × channel + channel-wide).
   * @deprecated Use `subscriptions.get(userId)`; removed in 15.0.
   */
  getSubscriptions(userId: string): Promise<Subscriptions<ClientTopic<C>>> {
    return this.request('GET', subscriptionsPath(userId));
  }

  /**
   * Patch the user's subscriptions (only what the patch names changes).
   * @deprecated Use `subscriptions.unsubscribe` / `subscriptions.subscribe`; removed in 15.0.
   */
  setSubscriptions(
    userId: string,
    patch: SubscriptionsPatch<ClientTopic<C>>
  ): Promise<Subscriptions<ClientTopic<C>>> {
    const refused = this.undeclaredTopics(patch);
    if (refused !== undefined) return Promise.reject(refused);
    return this.request('PUT', subscriptionsPath(userId), patch);
  }

  /**
   * `getSubscriptions` for the recipient of one message copy (preference page without sign-in).
   * @deprecated Use `subscriptions.get({ messageId })`; removed in 15.0.
   */
  getSubscriptionsByMessage(messageId: string): Promise<MessageSubscriptions<ClientTopic<C>>> {
    return this.request('GET', subscriptionsByMessagePath(messageId));
  }

  /**
   * `setSubscriptions` for the recipient of one message copy.
   * @deprecated Use `subscriptions.unsubscribe` / `subscriptions.subscribe` with `{ messageId }`;
   * removed in 15.0.
   */
  setSubscriptionsByMessage(
    messageId: string,
    patch: SubscriptionsPatch<ClientTopic<C>>
  ): Promise<MessageSubscriptions<ClientTopic<C>>> {
    const refused = this.undeclaredTopics(patch);
    if (refused !== undefined) return Promise.reject(refused);
    return this.request('PUT', subscriptionsByMessagePath(messageId), patch);
  }

  /**
   * Check every entry against the contract (a refused entry is named by its position), then send
   * them in requests of at most `MAX_SUBSCRIPTION_ENTRIES`, in order. Every entry is idempotent: a
   * failure part way can be retried with the same array. `skipped` indexes the array passed here.
   */
  private async changeSubscriptions(
    direction: 'unsubscribe' | 'subscribe',
    input: UnsubscribeEntry<ClientTopic<C>> | readonly UnsubscribeEntry<ClientTopic<C>>[]
  ): Promise<SubscriptionChangeResult> {
    const entries: readonly UnsubscribeEntry<ClientTopic<C>>[] = Array.isArray(input)
      ? input
      : [input as UnsubscribeEntry<ClientTopic<C>>];
    const path = `/subscriptions/${direction}`;
    const contract = this.options.contract;
    const issues: ContractIssue[] = [];
    // What the host checks is checked here first, across the whole array: a long import split
    // into several requests must not land its first requests and then be refused on a later one
    const latest = Date.now() + TS_FUTURE_TOLERANCE_MS;
    entries.forEach((entry, index) => {
      const { at } = entry as { at?: unknown };
      if (at !== undefined) {
        if (direction === 'subscribe') {
          issues.push({ path: `[${index}].at`, message: 'only an unsubscribe takes a time' });
        } else if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0 || at > latest) {
          issues.push({
            path: `[${index}].at`,
            message: 'must be a non-negative integer no later than 5 minutes in the future',
          });
        }
      }
      if ('messageId' in entry) {
        if (typeof entry.messageId !== 'string' || entry.messageId === '') {
          issues.push({ path: `[${index}].messageId`, message: 'must be a non-empty string' });
        }
        return;
      }
      if (typeof entry.userId !== 'string' || entry.userId === '') {
        issues.push({ path: `[${index}].userId`, message: 'must be a non-empty string' });
      }
      if (!(SUBSCRIPTION_CHANNELS as readonly string[]).includes(entry.channel)) {
        issues.push({ path: `[${index}].channel`, message: 'not a subscription channel' });
      }
      if (
        contract !== undefined &&
        entry.topic !== undefined &&
        !contract.topics.includes(entry.topic)
      ) {
        issues.push({ path: `[${index}].topic`, message: 'not a declared topic' });
      }
    });
    if (issues.length > 0) throw new JourneyValidationError(path, undefined, issues);
    const result: SubscriptionChangeResult = { ok: true, applied: 0, skipped: [] };
    for (let start = 0; start < entries.length; start += MAX_SUBSCRIPTION_ENTRIES) {
      const chunk = entries.slice(start, start + MAX_SUBSCRIPTION_ENTRIES);
      const answer = await this.post<SubscriptionChangeResult>(path, { entries: chunk });
      result.applied += answer.applied;
      for (const skip of answer.skipped) {
        result.skipped.push({ index: start + skip.index, reason: skip.reason });
      }
    }
    return result;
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

  private async sendTransactional(
    channel: TransactionalChannel,
    template: string,
    options: {
      userId?: string;
      email?: string;
      props?: unknown;
      idempotencyKey?: string;
      tag?: string;
    }
  ): Promise<TransactionalResponse> {
    const { userId, email, props, tag } = options;
    // The retries below are safe only under one key: made here when the caller gave none
    const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
    const body = {
      template,
      ...(userId === undefined ? {} : { userId }),
      ...(email === undefined ? {} : { email }),
      props: props ?? {},
      ...(tag === undefined ? {} : { tag }),
    };
    const retries = Math.max(0, this.options.retry?.retries ?? 2);
    const delayMs = Math.max(0, this.options.retry?.delayMs ?? 500);
    for (let attempt = 0; ; attempt++) {
      try {
        const data = await this.request<TransactionalResult>('POST', `/messages/${channel}`, body, {
          'idempotency-key': idempotencyKey,
        });
        return { data };
      } catch (caught) {
        const error = transactionalError(caught);
        if (attempt >= retries || !retryable(error)) return { error };
        await sleep(delayMs * 3 ** attempt);
      }
    }
  }

  /** One request whose failure is answered rather than thrown, as `{ error }`. */
  private async answer<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<BroadcastResponse<T>> {
    try {
      return { data: await this.request<T>(method, path, body) };
    } catch (caught) {
      return { error: transactionalError(caught) };
    }
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {}
  ): Promise<T> {
    const headers: Record<string, string> = { ...extraHeaders };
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

/** Any failure of a transactional request, as the one shape the caller branches on. */
function transactionalError(caught: unknown): TransactionalError {
  if (caught instanceof JourneyClientError) {
    let message = caught.body;
    try {
      const parsed = JSON.parse(caught.body) as { error?: unknown };
      if (typeof parsed.error === 'string') message = parsed.error;
    } catch {
      // Not JSON (a proxy's error page): the body as it came
    }
    return { code: caught.code ?? `http_${caught.status}`, message, status: caught.status };
  }
  const name = (caught as { name?: unknown } | null)?.name;
  const message = caught instanceof Error ? caught.message : String(caught);
  if (name === 'TimeoutError' || name === 'AbortError') {
    return { code: 'timeout', message, status: undefined };
  }
  if (caught instanceof SyntaxError)
    return { code: 'invalid_response', message, status: undefined };
  return { code: 'network_error', message, status: undefined };
}

const subscriptionsPath = (userId: string) => `/subscriptions/${encodeURIComponent(userId)}`;
const subscriptionsByMessagePath = (messageId: string) =>
  `/subscriptions/by-message/${encodeURIComponent(messageId)}`;

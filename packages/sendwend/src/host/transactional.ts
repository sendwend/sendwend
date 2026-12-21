import { deliver } from '../engine/interpreter';
import type { JourneyObserver, MessageSender, OutboundMessage, PushDevice } from '../engine/ports';
import { RECIPIENT_PROPERTY } from '../engine/recipient';
import type { ScalarIR } from '../ir';
import { UserErasedError } from '../store/erasure';
import type { JourneyStore, MessageOutcome } from '../store/index';
import { TemplateValidationError, type registryValidator } from '../templates';
import { isNonEmptyString, isPlainObject } from './batch';

/**
 * Transactional messages sent by API (`POST /messages/email`, `POST /messages/push`): a sign-up
 * code, a receipt, a password reset — one message to one person, sent now, outside any journey.
 *
 * Only a template that declares itself transactional (`transactional: true`, so `topic: null`)
 * can be sent this way, which is why no opt-out ever holds one back. The copy goes through the
 * engine's own delivery (`deliver`): recorded first, claimed, sent at most once, settled — so it
 * shows in the message log and its tracking works like a journey's.
 *
 * A caller that retries (a timeout, a crash) passes the same `Idempotency-Key`: the request is
 * answered with the copies the first one sent, and nothing goes out twice. Without a key every
 * request sends.
 */

/** The workflow column of a transactional copy: no journey, so a name no workflow can have. */
export const TRANSACTIONAL_WORKFLOW = '$transactional';

export type TransactionalChannel = 'email' | 'push';

export interface TransactionalParts {
  store: JourneyStore;
  messages: MessageSender;
  observer: JourneyObserver;
  templates: ReturnType<typeof registryValidator>;
}

/** One copy the request sent, or would have sent. */
export interface TransactionalCopy {
  messageId: string;
  /**
   * `sent`: the transport took it. `undelivered`: it was settled without delivery, under `reason`
   * (`no_recipient` for an email with no address, `no_device` for a push to nobody, or the
   * provider's refusal). `pending`: an earlier attempt claimed it and never settled.
   */
  status: 'sent' | 'undelivered' | 'pending';
  reason?: string;
}

export interface TransactionalResult {
  status: number;
  body:
    | { replayed: boolean; messages: TransactionalCopy[] }
    | {
        error: string;
        code: TransactionalErrorCode;
        issues?: unknown;
        messages?: TransactionalCopy[];
      };
}

export type TransactionalErrorCode =
  | 'invalid_request'
  | 'invalid_idempotency_key'
  | 'template_not_found'
  | 'template_not_transactional'
  | 'idempotency_key_reused'
  | 'idempotency_key_in_flight'
  | 'provider_unavailable'
  | 'not_supported';

/** A copy claimed this recently and not yet settled is still being sent by another request. */
const IN_FLIGHT_MS = 60_000;

/** Printable ASCII, at most 255 characters, without `#` (it separates a push's device copies). */
const IDEMPOTENCY_KEY = /^[\x21-\x22\x24-\x7e]{1,255}$/;

const refuse = (
  status: number,
  code: TransactionalErrorCode,
  error: string,
  issues?: unknown
): TransactionalResult => ({
  status,
  body: { error, code, ...(issues === undefined ? {} : { issues }) },
});

/**
 * One transactional request. The body is untrusted JSON: `template` (the id), `to` (`{ userId }`
 * or `{ visitorId }`, plus `email` to send an email to an address other than the profile's),
 * `props`, and an optional `tag` that names the call site in the message log.
 */
export async function sendTransactional(
  channel: TransactionalChannel,
  body: Record<string, unknown>,
  idempotencyKey: string | null,
  parts: TransactionalParts
): Promise<TransactionalResult> {
  const { store, templates } = parts;
  const messagesByKey = store.reporting.messagesByKey?.bind(store.reporting);
  if (messagesByKey === undefined) {
    return refuse(501, 'not_supported', 'this store does not serve transactional messages');
  }
  if (idempotencyKey !== null && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    return refuse(
      400,
      'invalid_idempotency_key',
      'Idempotency-Key must be 1 to 255 printable ASCII characters, without #'
    );
  }

  const { template, to, props = {}, tag } = body;
  if (!isNonEmptyString(template)) {
    return refuse(400, 'invalid_request', 'template required');
  }
  if (!isPlainObject(to)) {
    return refuse(400, 'invalid_request', 'to required: { userId } or { visitorId }');
  }
  const { userId, visitorId, email } = to;
  if ((userId === undefined) === (visitorId === undefined)) {
    return refuse(400, 'invalid_request', 'to takes exactly one of userId and visitorId');
  }
  if (userId !== undefined && !isNonEmptyString(userId)) {
    return refuse(400, 'invalid_request', 'to.userId must be a non-empty string');
  }
  if (visitorId !== undefined && !isNonEmptyString(visitorId)) {
    return refuse(400, 'invalid_request', 'to.visitorId must be a non-empty string');
  }
  if (email !== undefined && (channel !== 'email' || !isNonEmptyString(email))) {
    return refuse(
      400,
      'invalid_request',
      channel === 'email' ? 'to.email must be a non-empty string' : 'to.email is for an email'
    );
  }
  if (!isPlainObject(props)) {
    return refuse(400, 'invalid_request', 'props must be an object');
  }
  if (tag !== undefined && !isNonEmptyString(tag)) {
    return refuse(400, 'invalid_request', 'tag must be a non-empty string');
  }

  const policy = templates.describe({ channel, template });
  if (policy === undefined) {
    return refuse(404, 'template_not_found', `${channel} template '${template}' is not registered`);
  }
  if (policy.topic !== null) {
    return refuse(
      400,
      'template_not_transactional',
      `${channel} template '${template}' has a topic: only a transactional template (transactional: true) can be sent by API`
    );
  }
  // A refusal throws TemplateValidationError, which the route answers with a 400 and its issues.
  // The senders get the caller's props, not the parsed ones: the renderers parse them again, and
  // a transform's output (a string turned into a Date) would not parse a second time
  const input = props as Record<string, ScalarIR | undefined>;
  templates.validate({ channel, template, props: input });

  const key = `${TRANSACTIONAL_WORKFLOW}:${channel}:${idempotencyKey ?? crypto.randomUUID()}`;
  const earlier = idempotencyKey === null ? [] : await messagesByKey(key);
  if (earlier.some((copy) => copy.template !== template)) {
    return refuse(
      422,
      'idempotency_key_reused',
      `Idempotency-Key was used for ${channel} template '${earlier[0]?.template}'`
    );
  }
  const now = Date.now();
  if (earlier.some((copy) => settled(copy) === undefined && inFlight(copy, now))) {
    return refuse(
      409,
      'idempotency_key_in_flight',
      'a request with this Idempotency-Key is still being sent'
    );
  }

  const ids = userId !== undefined ? { userId } : { visitorId: visitorId as string };
  const { subject } = await store.resolveSubject(ids, now);
  const base = {
    workflow: TRANSACTIONAL_WORKFLOW,
    instanceId: key,
    nodeId: tag ?? template,
    channel,
    template,
    props: input,
    subject,
    topic: null,
    ...(policy.redelivery === 'resend' ? { redelivery: 'resend' as const } : {}),
    ...(policy.sensitive === true ? { sensitive: true as const } : {}),
  } satisfies Omit<OutboundMessage, 'idempotencyKey'>;
  const ctx = { observer: parts.observer, messages: parts.messages };
  // A thrown send (the provider is down, a 5xx) released the copy's claim: the request answers
  // 503 and the caller retries with the same key, which sends what did not go out and nothing else
  let failed: unknown;
  const send = async (message: OutboundMessage): Promise<void> => {
    try {
      await deliver(message, ctx);
    } catch (error) {
      if (error instanceof UserErasedError || error instanceof TemplateValidationError) throw error;
      console.error(`[transactional] ${message.idempotencyKey} was not sent`, error);
      failed ??= error;
    }
  };

  if (channel === 'email') {
    const recipient = isNonEmptyString(email) ? email : await profileEmail(store, subject);
    await send({ ...base, recipient, idempotencyKey: key });
  } else {
    // A replay goes to the devices the first request found, not to ones registered since
    const devices: PushDevice[] =
      earlier.length > 0 ? earlierDevices(earlier, key) : await store.listDevices(subject);
    if (devices.length === 0 && earlier.length === 0) {
      await parts.observer.messageSkipped?.({ ...base, idempotencyKey: key }, 'no_device');
    }
    for (const device of devices) {
      await send({
        ...base,
        recipient: device.token,
        device,
        idempotencyKey: `${key}#${device.token}`,
      });
    }
  }

  const copies = (await messagesByKey(key)).map(describeCopy);
  if (failed !== undefined) {
    return {
      status: 503,
      body: {
        error:
          idempotencyKey === null
            ? 'the provider did not take the message: retry the request'
            : 'the provider did not take the message: retry with the same Idempotency-Key',
        code: 'provider_unavailable',
        messages: copies,
      },
    };
  }
  return { status: 200, body: { replayed: earlier.length > 0, messages: copies } };
}

async function profileEmail(store: JourneyStore, subject: string): Promise<string | undefined> {
  const path = RECIPIENT_PROPERTY.email ?? 'email';
  const value = (await store.getProfile(subject))?.[path];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** The devices a push's earlier copies went to, read back from their keys and channels. */
function earlierDevices(earlier: readonly MessageOutcome[], key: string): PushDevice[] {
  const devices: PushDevice[] = [];
  for (const copy of earlier) {
    if (!copy.idempotencyKey.startsWith(`${key}#`)) continue;
    const token = copy.idempotencyKey.slice(key.length + 1);
    devices.push({ token, platform: copy.channel.replace(/^push_/, '') });
  }
  return devices;
}

function settled(copy: MessageOutcome): 'sent' | 'undelivered' | undefined {
  if (copy.deliveredAt !== undefined) return 'sent';
  if (copy.undeliveredReason !== undefined) return 'undelivered';
  return undefined;
}

function inFlight(copy: MessageOutcome, now: number): boolean {
  return copy.claimedAt !== undefined && now - copy.claimedAt < IN_FLIGHT_MS;
}

function describeCopy(copy: MessageOutcome): TransactionalCopy {
  const status = settled(copy) ?? 'pending';
  return {
    messageId: copy.id,
    status,
    ...(status === 'undelivered' && copy.undeliveredReason !== undefined
      ? { reason: copy.undeliveredReason }
      : {}),
  };
}

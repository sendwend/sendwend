import { mimeAddress } from '../email';
import type { EmailMessage, EmailTransport } from '../email-sender';
import { awaitAnswer, isRetryableStatus } from '../engine/retry';

/**
 * `emailTransport` from `sendwend/resend` (also `resendEmailTransport` from `sendwend/transports`) — email through
 * Resend's REST API (`POST /emails`) over plain `fetch`, so the same transport runs in a Worker,
 * a Lambda and Node. Nothing here loads the Resend SDK.
 *
 * Unlike SES and Cloudflare Email, Resend de-duplicates: the copy's `idempotencyKey` goes along
 * as the `Idempotency-Key` header, so a retry of a send Resend already took (its answer lost on
 * the way back) is not delivered twice while Resend remembers the key (24 hours).
 */

export interface ResendEmailTransportOptions {
  /** A Resend API key allowed to send (`re_...`). */
  apiKey: string;
  /** Defaults to `https://api.resend.com`. */
  endpoint?: string;
  fetch?: typeof fetch;
}

/** `emailTransport`'s options under `sendwend/resend`. */
export type EmailTransportOptions = ResendEmailTransportOptions;

/**
 * Error names that fail the same way whatever the status line says: a quota is spent until
 * Resend resets it, far beyond a step's retries. `concurrent_idempotent_requests` is the opposite
 * case: a 409 while the first request with the key is still in flight, worth another attempt.
 */
const NOT_RETRYABLE: ReadonlySet<string> = new Set([
  'daily_quota_exceeded',
  'monthly_quota_exceeded',
]);
const RETRYABLE: ReadonlySet<string> = new Set(['concurrent_idempotent_requests']);

/** Resend refused the email: `type` is Resend's error name (`validation_error`, `rate_limit_exceeded`, ...). */
export class ResendSendError extends Error {
  override readonly name = 'ResendSendError';
  /** A refused request (a bad key, an unverified domain) fails the same way every time. */
  readonly retryable: boolean;
  /** What a refused email settles under in the delivery report: Resend's error name, else the status. */
  readonly reason: string;
  constructor(
    readonly status: number,
    readonly type: string | undefined,
    message: string
  ) {
    super(`Resend send failed (${status}${type === undefined ? '' : ` ${type}`}): ${message}`);
    this.reason = type === undefined ? `Refused${status}` : `resend_${type}`;
    this.retryable =
      type !== undefined && RETRYABLE.has(type)
        ? true
        : type !== undefined && NOT_RETRYABLE.has(type)
          ? false
          : isRetryableStatus(status);
  }
}

/** Resend takes keys of up to 256 characters: a longer one is sent as its SHA-256. */
async function idempotencyHeader(key: string): Promise<string> {
  if (key.length <= 256) return key;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

type ResendAnswer = { id?: unknown; name?: unknown; message?: unknown };

function readJson(text: string): ResendAnswer | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : null;
  } catch {
    return null;
  }
}

/**
 * Email through Resend. The same name is exported by `sendwend/aws` (SES) and
 * `sendwend/cloudflare` (Cloudflare Email): the import path picks the provider.
 *
 *   import { emailTransport } from 'sendwend/resend';
 *   email: (env) => emailTransport({ apiKey: env.RESEND_API_KEY }),
 */
export function emailTransport(options: ResendEmailTransportOptions): EmailTransport {
  // Checked at runtime too: a JS caller (or an unset env var) can pass none
  if (typeof options?.apiKey !== 'string' || options.apiKey.trim() === '') {
    throw new TypeError('emailTransport (Resend) needs { apiKey }');
  }
  const { apiKey } = options;
  const endpoint = (options.endpoint ?? 'https://api.resend.com').replace(/\/$/, '');
  const fetchImpl = options.fetch ?? fetch;
  return {
    async send(message: EmailMessage) {
      const body = JSON.stringify({
        from: mimeAddress(message.from),
        to: [message.to],
        ...(message.replyTo === undefined ? {} : { reply_to: mimeAddress(message.replyTo) }),
        subject: message.subject,
        html: message.html,
        ...(message.headers === undefined ? {} : { headers: message.headers }),
      });
      const idempotencyKey = await idempotencyHeader(message.idempotencyKey);
      const response = await awaitAnswer('Resend send', () =>
        fetchImpl(`${endpoint}/emails`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
          },
          body,
        })
      );
      // The status is the answer: a 2xx whose body cannot be read took the email (only its id is
      // lost), anything else refused it
      const text = await response.text().catch(() => '');
      const parsed = readJson(text);
      if (!response.ok) {
        const type =
          typeof parsed?.name === 'string' && parsed.name !== '' ? parsed.name : undefined;
        const said = typeof parsed?.message === 'string' ? parsed.message : text;
        throw new ResendSendError(response.status, type, said);
      }
      const id = parsed?.id;
      return typeof id === 'string' ? { providerMessageId: id } : {};
    },
  };
}

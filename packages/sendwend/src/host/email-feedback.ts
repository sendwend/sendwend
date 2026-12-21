import type { EmailFeedback } from '../store/index';

/**
 * Bounce and complaint reports from the email providers, verified and read into `EmailFeedback`.
 * Each provider signs its reports its own way; anything that does not verify is refused, because a
 * forged report would stop a user's email. Only what stops email is read: a permanent bounce and a
 * spam complaint. A soft bounce, a delay and a delivery are left to the provider.
 */

const utf8 = new TextEncoder();

/** A request that verified: the reports it carries (often none), or a confirmation to answer. */
export type FeedbackRead =
  | { ok: true; reports: EmailFeedback[] }
  | { ok: false; status: 400 | 401 | 403 | 503; error: string };

/**
 * What verifying needs could not be had (SNS's certificate did not arrive): not a forgery, so
 * the provider is answered 503 and delivers the report again, rather than 401, which it takes
 * as final.
 */
export class VerificationUnavailableError extends Error {
  override readonly name = 'VerificationUnavailableError';
}

/* --------------------------------- Resend ---------------------------------- */

/** How far a Resend (Svix) signature's timestamp may be from now: Svix's own tolerance. */
const SVIX_TOLERANCE_MS = 5 * 60 * 1000;

function base64Bytes(value: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/**
 * Whether `body` carries a valid Svix signature (how Resend signs its webhooks): an HMAC-SHA256,
 * keyed by the endpoint's `whsec_` secret, over `${svix-id}.${svix-timestamp}.${body}`. The
 * `svix-signature` header lists one or more `v1,<base64>` signatures (more while a secret
 * rotates); one match is enough. A timestamp more than five minutes away is refused, so a
 * captured request cannot be replayed later.
 */
export async function verifySvix(
  headers: Headers,
  body: string,
  secret: string,
  now = Date.now()
): Promise<boolean> {
  const id = headers.get('svix-id') ?? headers.get('webhook-id');
  const timestamp = headers.get('svix-timestamp') ?? headers.get('webhook-timestamp');
  const signatures = headers.get('svix-signature') ?? headers.get('webhook-signature');
  if (id === null || timestamp === null || signatures === null) return false;
  if (!/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now - Number(timestamp) * 1000) > SVIX_TOLERANCE_MS) return false;
  const raw = base64Bytes(secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret);
  if (raw === undefined || raw.length === 0) return false;
  const key = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'verify',
  ]);
  const signed = utf8.encode(`${id}.${timestamp}.${body}`);
  for (const entry of signatures.split(' ')) {
    const [version, value] = entry.split(',', 2);
    if (version !== 'v1' || value === undefined) continue;
    const signature = base64Bytes(value);
    // `verify` compares in constant time
    if (signature !== undefined && (await crypto.subtle.verify('HMAC', key, signature, signed))) {
      return true;
    }
  }
  return false;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** When the provider saw it: the report's own time, else now. */
function timeOf(value: unknown, fallback: number): number {
  if (typeof value !== 'string') return fallback;
  const at = Date.parse(value);
  return Number.isNaN(at) ? fallback : at;
}

/**
 * One Resend webhook event: `email.bounced` with a `Permanent` bounce, `email.suppressed` (Resend
 * did not send it, the address being on its suppression list for an earlier bounce or
 * complaint), or `email.complained`. `data.email_id` is the id Resend's send answered with.
 */
export function resendReports(event: unknown, now = Date.now()): EmailFeedback[] {
  if (!isRecord(event) || !isRecord(event.data)) return [];
  const id = event.data.email_id;
  if (typeof id !== 'string' || id === '') return [];
  const at = timeOf(event.created_at ?? event.data.created_at, now);
  switch (event.type) {
    case 'email.complained':
      return [{ providerMessageId: id, kind: 'complaint', at }];
    case 'email.suppressed':
      return [{ providerMessageId: id, kind: 'bounce', at }];
    case 'email.bounced': {
      const bounce = isRecord(event.data.bounce) ? event.data.bounce : {};
      return bounce.type === 'Permanent' ? [{ providerMessageId: id, kind: 'bounce', at }] : [];
    }
    default:
      return [];
  }
}

/** `POST /feedback/resend`: a Resend webhook, signed with the endpoint's secret. */
export async function readResend(
  request: Request,
  secret: string,
  now = Date.now()
): Promise<FeedbackRead> {
  const body = await request.text();
  if (!(await verifySvix(request.headers, body, secret, now))) {
    return { ok: false, status: 401, error: 'invalid signature' };
  }
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return { ok: false, status: 400, error: 'invalid JSON body' };
  }
  return { ok: true, reports: resendReports(event, now) };
}

/* ------------------------------ SES (over SNS) ----------------------------- */

/**
 * An SNS signing certificate's address: HTTPS, on SNS's own host in a region, a `.pem`. Anything
 * else could be a certificate of the sender's choosing, which would verify their own signature.
 */
const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

function isSnsUrl(value: unknown, path?: RegExp): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' && SNS_HOST.test(url.hostname) && (path?.test(url.pathname) ?? true)
    );
  } catch {
    return false;
  }
}

/** The keys SNS signs, in the order it signs them, per message type. */
const SIGNED_KEYS: Record<string, readonly string[]> = {
  Notification: ['Message', 'MessageId', 'Subject', 'Timestamp', 'TopicArn', 'Type'],
  SubscriptionConfirmation: [
    'Message',
    'MessageId',
    'SubscribeURL',
    'Timestamp',
    'Token',
    'TopicArn',
    'Type',
  ],
  UnsubscribeConfirmation: [
    'Message',
    'MessageId',
    'SubscribeURL',
    'Timestamp',
    'Token',
    'TopicArn',
    'Type',
  ],
};

/** `key\nvalue\n` for each signed key the message has (only `Subject` is ever absent). */
function stringToSign(message: Record<string, unknown>): string | undefined {
  const keys = SIGNED_KEYS[String(message.Type)];
  if (keys === undefined) return undefined;
  let out = '';
  for (const key of keys) {
    const value = message[key];
    if (value === undefined && key === 'Subject') continue;
    if (typeof value !== 'string') return undefined;
    out += `${key}\n${value}\n`;
  }
  return out;
}

/* A DER reader just deep enough to take the public key out of an X.509 certificate */

interface Der {
  tag: number;
  /** Where the element starts, and where its content starts and ends. */
  start: number;
  body: number;
  end: number;
}

function readDer(bytes: Uint8Array, at: number): Der {
  if (at + 2 > bytes.length) throw new Error('truncated DER');
  const tag = bytes[at];
  let length = bytes[at + 1];
  let body = at + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || body + count > bytes.length) throw new Error('bad DER length');
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[body + i];
    body += count;
  }
  const end = body + length;
  if (end > bytes.length) throw new Error('truncated DER');
  return { tag, start: at, body, end };
}

/** The children of a constructed element. */
function children(bytes: Uint8Array, parent: Der): Der[] {
  const out: Der[] = [];
  for (let at = parent.body; at < parent.end;) {
    const child = readDer(bytes, at);
    out.push(child);
    at = child.end;
  }
  return out;
}

/**
 * The SubjectPublicKeyInfo of a DER certificate: `Certificate ::= SEQUENCE { tbsCertificate,
 * ... }`, and in `tbsCertificate` it follows the optional `[0]` version, the serial number, the
 * signature algorithm, the issuer, the validity and the subject.
 */
export function certificatePublicKey(der: Uint8Array): Uint8Array<ArrayBuffer> {
  const certificate = readDer(der, 0);
  const tbs = children(der, certificate)[0];
  if (tbs === undefined) throw new Error('not a certificate');
  const fields = children(der, tbs);
  const offset = fields[0]?.tag === 0xa0 ? 1 : 0;
  const spki = fields[offset + 5];
  if (spki?.tag !== 0x30) throw new Error('no public key in the certificate');
  return der.slice(spki.start, spki.end);
}

function pemBytes(pem: string): Uint8Array<ArrayBuffer> {
  const base64 = pem
    .replace(/-----BEGIN CERTIFICATE-----/, '')
    .replace(/-----END CERTIFICATE-----[\s\S]*$/, '')
    .replace(/\s+/g, '');
  const bytes = base64Bytes(base64);
  if (bytes === undefined) throw new Error('not a PEM certificate');
  return bytes;
}

/** Signing keys by certificate address and algorithm: SNS signs with a few keys for months. */
const snsKeys = new Map<string, Promise<CryptoKey>>();

function snsKey(
  url: string,
  hash: 'SHA-1' | 'SHA-256',
  fetchImpl: typeof fetch
): Promise<CryptoKey> {
  const cacheKey = `${hash} ${url}`;
  let key = snsKeys.get(cacheKey);
  if (key === undefined) {
    key = (async () => {
      const response = await fetchImpl(url);
      if (!response.ok) throw new Error(`SNS certificate ${url}: HTTP ${response.status}`);
      const spki = certificatePublicKey(pemBytes(await response.text()));
      return crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash }, false, [
        'verify',
      ]);
    })();
    snsKeys.set(cacheKey, key);
    // A failed fetch is not kept: the next report tries again
    key.catch(() => snsKeys.delete(cacheKey));
  }
  return key;
}

/**
 * Whether an SNS message is signed by SNS: version 1 (SHA1withRSA) or 2 (SHA256withRSA), with
 * the certificate fetched from SNS's own host only.
 */
export async function verifySns(
  message: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  const version = message.SignatureVersion;
  const hash = version === '1' ? 'SHA-1' : version === '2' ? 'SHA-256' : undefined;
  if (hash === undefined || typeof message.Signature !== 'string') return false;
  if (!isSnsUrl(message.SigningCertURL, /\.pem$/)) return false;
  const signed = stringToSign(message);
  const signature = base64Bytes(message.Signature);
  if (signed === undefined || signature === undefined) return false;
  let key: CryptoKey;
  try {
    key = await snsKey(message.SigningCertURL, hash, fetchImpl);
  } catch (error) {
    throw new VerificationUnavailableError(`SNS certificate ${message.SigningCertURL}`, {
      cause: error,
    });
  }
  try {
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, utf8.encode(signed));
  } catch (error) {
    console.error('[workflow] verifying an SNS message failed', error);
    return false;
  }
}

/**
 * What one SES notification reports. SES sends it two ways, both read here: an identity's
 * feedback notifications (`notificationType`) and a configuration set's event publishing
 * (`eventType`). `mail.messageId` is the MessageId SES's send answered with. A `Permanent` bounce
 * and a complaint stop email; a complaint whose feedback type is `not-spam` does not.
 */
export function sesReports(notification: unknown, now = Date.now()): EmailFeedback[] {
  if (!isRecord(notification) || !isRecord(notification.mail)) return [];
  const id = notification.mail.messageId;
  if (typeof id !== 'string' || id === '') return [];
  const type = notification.notificationType ?? notification.eventType;
  if (type === 'Bounce' && isRecord(notification.bounce)) {
    if (notification.bounce.bounceType !== 'Permanent') return [];
    return [
      { providerMessageId: id, kind: 'bounce', at: timeOf(notification.bounce.timestamp, now) },
    ];
  }
  if (type === 'Complaint' && isRecord(notification.complaint)) {
    if (notification.complaint.complaintFeedbackType === 'not-spam') return [];
    return [
      {
        providerMessageId: id,
        kind: 'complaint',
        at: timeOf(notification.complaint.timestamp, now),
      },
    ];
  }
  return [];
}

/**
 * `POST /feedback/ses`: SES's notifications, delivered by an SNS topic's HTTPS subscription.
 * Only the topics in `topics` are heard: any AWS account can sign an SNS message, so the
 * signature alone proves nothing about whose topic sent it. A subscription confirmation from
 * one of them is confirmed here, by fetching its `SubscribeURL`.
 */
export async function readSes(
  request: Request,
  topics: readonly string[],
  fetchImpl: typeof fetch = fetch,
  now = Date.now()
): Promise<FeedbackRead> {
  let message: unknown;
  try {
    message = JSON.parse(await request.text());
  } catch {
    return { ok: false, status: 400, error: 'invalid JSON body' };
  }
  if (!isRecord(message)) return { ok: false, status: 400, error: 'not an SNS message' };
  if (typeof message.TopicArn !== 'string' || !topics.includes(message.TopicArn)) {
    return { ok: false, status: 403, error: 'topic not allowed' };
  }
  try {
    if (!(await verifySns(message, fetchImpl))) {
      return { ok: false, status: 401, error: 'invalid signature' };
    }
  } catch (error) {
    if (!(error instanceof VerificationUnavailableError)) throw error;
    console.error('[workflow] an SNS message could not be verified now', error);
    return { ok: false, status: 503, error: 'signature cannot be verified now' };
  }
  if (message.Type === 'SubscriptionConfirmation') {
    if (!isSnsUrl(message.SubscribeURL)) {
      return { ok: false, status: 400, error: 'invalid SubscribeURL' };
    }
    const confirmed = await fetchImpl(message.SubscribeURL);
    // Unconfirmed, the subscription never delivers: a 503 has SNS send the confirmation again
    if (!confirmed.ok) {
      console.error(`[workflow] confirming the SNS subscription failed: HTTP ${confirmed.status}`);
      return { ok: false, status: 503, error: 'subscription not confirmed' };
    }
    return { ok: true, reports: [] };
  }
  if (message.Type !== 'Notification' || typeof message.Message !== 'string') {
    return { ok: true, reports: [] };
  }
  let notification: unknown;
  try {
    notification = JSON.parse(message.Message);
  } catch {
    return { ok: true, reports: [] };
  }
  return { ok: true, reports: sesReports(notification, now) };
}

/** The topic ARNs a comma-separated env value lists. */
export function topicList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((topic) => topic.trim())
    .filter((topic) => topic !== '');
}

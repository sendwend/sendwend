import { createElement } from 'react';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  certificatePublicKey,
  readSes,
  resendReports,
  sesReports,
  verifySns,
  verifySvix,
} from '../src/host/email-feedback';
import { createJourneyHost } from '../src/host/journey-host';
import type { JourneyEnv } from '../src/host/platform';
import { defineConfig, defineContract, emailTemplate } from '../src/index';
import { renderDrizzleSchema, renderPostgresDdl } from '../src/store/tables';
import { makeEnv } from './fake-cloudflare';
import { type PgliteDatabase, pgliteDatabase, seedUsers, truncateAll } from './pglite';

/**
 * The email providers' bounce and complaint reports (`POST /feedback/resend`, `POST
 * /feedback/ses`): verified, matched to the copy by the provider's id, and recorded as the
 * channel-wide email opt-out, so no email with a topic goes to that user again.
 */

const utf8 = new TextEncoder();
const base64 = (bytes: Uint8Array | ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));

/* --------------------------------- Resend ---------------------------------- */

const SECRET_BYTES = Uint8Array.from({ length: 24 }, (_, i) => i + 1);
const SECRET = `whsec_${base64(SECRET_BYTES)}`;

async function svixHeaders(body: string, at = Date.now(), secret = SECRET_BYTES) {
  const id = 'msg_2abc';
  const timestamp = String(Math.floor(at / 1000));
  const key = await crypto.subtle.importKey(
    'raw',
    secret,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    utf8.encode(`${id}.${timestamp}.${body}`)
  );
  return {
    'svix-id': id,
    'svix-timestamp': timestamp,
    'svix-signature': `v1,${base64(signature)}`,
  };
}

describe('verifySvix', () => {
  test('takes a signature by the secret, among others, and nothing else', async () => {
    const body = '{"type":"email.bounced"}';
    const headers = new Headers(await svixHeaders(body));
    expect(await verifySvix(headers, body, SECRET)).toBe(true);
    // A rotation lists the old signature beside the new one
    headers.set('svix-signature', `v1,AAAA ${headers.get('svix-signature')}`);
    expect(await verifySvix(headers, body, SECRET)).toBe(true);
    expect(await verifySvix(headers, `${body} `, SECRET)).toBe(false);
    const other = new Headers(await svixHeaders(body, Date.now(), Uint8Array.of(9, 9, 9)));
    expect(await verifySvix(other, body, SECRET)).toBe(false);
    expect(await verifySvix(new Headers(), body, SECRET)).toBe(false);
  });

  test('refuses a timestamp more than five minutes away', async () => {
    const body = '{}';
    const old = new Headers(await svixHeaders(body, Date.now() - 6 * 60 * 1000));
    expect(await verifySvix(old, body, SECRET)).toBe(false);
  });
});

describe('resendReports', () => {
  const data = { email_id: 're_1', created_at: '2026-12-01T10:00:00.000Z' };
  test('a permanent bounce, a suppressed send and a complaint stop email', () => {
    const at = Date.parse('2026-12-01T10:00:00.000Z');
    expect(
      resendReports({
        type: 'email.bounced',
        data: { ...data, bounce: { type: 'Permanent', subType: 'General' } },
      })
    ).toEqual([{ providerMessageId: 're_1', kind: 'bounce', at }]);
    expect(resendReports({ type: 'email.suppressed', data })).toEqual([
      { providerMessageId: 're_1', kind: 'bounce', at },
    ]);
    expect(resendReports({ type: 'email.complained', data })).toEqual([
      { providerMessageId: 're_1', kind: 'complaint', at },
    ]);
  });

  test('a soft bounce, a delivery or a malformed event report nothing', () => {
    expect(
      resendReports({ type: 'email.bounced', data: { ...data, bounce: { type: 'Temporary' } } })
    ).toEqual([]);
    expect(resendReports({ type: 'email.delivered', data })).toEqual([]);
    expect(resendReports({ type: 'email.complained', data: {} })).toEqual([]);
    expect(resendReports('nope')).toEqual([]);
  });
});

/* ------------------------------ SES (over SNS) ----------------------------- */

/** A DER element. */
function der(tag: number, ...content: Uint8Array[]): Uint8Array {
  const bytes: number[] = [];
  for (const part of content) bytes.push(...part);
  const body = Uint8Array.from(bytes);
  const length =
    body.length < 0x80
      ? [body.length]
      : body.length < 0x100
        ? [0x81, body.length]
        : [0x82, body.length >> 8, body.length & 0xff];
  return Uint8Array.from([tag, ...length, ...body]);
}

/** A certificate shaped as X.509 is, around `spki`: all the reader looks at. */
function certificate(spki: Uint8Array): string {
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Uint8Array.of(2))),
    der(0x02, Uint8Array.of(1)),
    der(0x30),
    der(0x30),
    der(0x30),
    der(0x30),
    spki
  );
  const cert = der(0x30, tbs, der(0x30), der(0x03, Uint8Array.of(0)));
  return `-----BEGIN CERTIFICATE-----\n${base64(cert)}\n-----END CERTIFICATE-----\n`;
}

const TOPIC = 'arn:aws:sns:us-east-1:123456789012:ses-feedback';
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem';

let snsKeys: { publicKey: CryptoKey; privateKey: CryptoKey };
let pem: string;
beforeAll(async () => {
  snsKeys = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  pem = certificate(new Uint8Array(await crypto.subtle.exportKey('spki', snsKeys.publicKey)));
});

const SIGNED: Record<string, string[]> = {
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
};

async function snsMessage(fields: Record<string, string>): Promise<Record<string, string>> {
  const message: Record<string, string> = {
    MessageId: 'sns-1',
    Timestamp: '2026-12-01T10:00:00.000Z',
    TopicArn: TOPIC,
    SignatureVersion: '2',
    SigningCertURL: CERT_URL,
    ...fields,
  };
  const text = (SIGNED[message.Type] ?? [])
    .filter((key) => message[key] !== undefined)
    .map((key) => `${key}\n${message[key]}\n`)
    .join('');
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    snsKeys.privateKey,
    utf8.encode(text)
  );
  return { ...message, Signature: base64(signature) };
}

/** SNS's certificate host, and whatever else is fetched (the subscription confirmation). */
function snsFetch() {
  const fetched: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    fetched.push(url);
    if (url === CERT_URL) return new Response(pem);
    return new Response('<ConfirmSubscriptionResponse/>');
  }) as typeof fetch;
  return { fetchImpl, fetched };
}

const bounce = (messageId: string, bounceType = 'Permanent') =>
  JSON.stringify({
    notificationType: 'Bounce',
    bounce: { bounceType, timestamp: '2026-12-01T10:00:00.000Z' },
    mail: { messageId },
  });

describe('verifySns', () => {
  test("takes the public key out of SNS's certificate", async () => {
    const der = Uint8Array.from(atob(pem.split('\n')[1] ?? ''), (c) => c.charCodeAt(0));
    expect(base64(certificatePublicKey(der))).toBe(
      base64(await crypto.subtle.exportKey('spki', snsKeys.publicKey))
    );
  });

  test('verifies a message SNS signed, and nothing changed since', async () => {
    const { fetchImpl } = snsFetch();
    const message = await snsMessage({ Type: 'Notification', Message: bounce('ses-1') });
    expect(await verifySns(message, fetchImpl)).toBe(true);
    expect(await verifySns({ ...message, Message: bounce('ses-2') }, fetchImpl)).toBe(false);
  });

  test('fetches a certificate only from SNS', async () => {
    const { fetchImpl, fetched } = snsFetch();
    const message = await snsMessage({
      Type: 'Notification',
      Message: bounce('ses-1'),
      SigningCertURL: 'https://evil.test/sns.us-east-1.amazonaws.com/cert.pem',
    });
    expect(await verifySns(message, fetchImpl)).toBe(false);
    expect(fetched).toEqual([]);
  });
});

describe('sesReports', () => {
  test('reads both notification kinds: feedback notifications and event publishing', () => {
    const at = Date.parse('2026-12-01T10:00:00.000Z');
    expect(sesReports(JSON.parse(bounce('ses-1')))).toEqual([
      { providerMessageId: 'ses-1', kind: 'bounce', at },
    ]);
    expect(
      sesReports({
        eventType: 'Complaint',
        complaint: { complaintFeedbackType: 'abuse', timestamp: '2026-12-01T10:00:00.000Z' },
        mail: { messageId: 'ses-2' },
      })
    ).toEqual([{ providerMessageId: 'ses-2', kind: 'complaint', at }]);
  });

  test('a transient bounce, a not-spam report and a delivery stop nothing', () => {
    expect(sesReports(JSON.parse(bounce('ses-1', 'Transient')))).toEqual([]);
    expect(
      sesReports({
        notificationType: 'Complaint',
        complaint: { complaintFeedbackType: 'not-spam' },
        mail: { messageId: 'ses-1' },
      })
    ).toEqual([]);
    expect(sesReports({ notificationType: 'Delivery', mail: { messageId: 'ses-1' } })).toEqual([]);
  });
});

describe('readSes', () => {
  const post = (body: unknown) =>
    new Request('https://worker.test/feedback/ses', { method: 'POST', body: JSON.stringify(body) });

  test('confirms the subscription of a listed topic', async () => {
    const { fetchImpl, fetched } = snsFetch();
    const confirm = 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t';
    const message = await snsMessage({
      Type: 'SubscriptionConfirmation',
      Message: 'You have chosen to subscribe',
      SubscribeURL: confirm,
      Token: 't',
    });
    expect(await readSes(post(message), [TOPIC], fetchImpl)).toEqual({ ok: true, reports: [] });
    expect(fetched).toContain(confirm);
  });

  test('answers 503, which SNS retries, while its certificate cannot be fetched', async () => {
    const unavailable = (async () => new Response('busy', { status: 503 })) as typeof fetch;
    const message = await snsMessage({
      Type: 'Notification',
      Message: bounce('ses-1'),
      SigningCertURL: 'https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-down.pem',
    });
    expect(await readSes(post(message), [TOPIC], unavailable)).toMatchObject({ status: 503 });
  });

  test('answers 503 when the confirmation fails, so SNS sends it again', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : input.toString();
      return url === CERT_URL ? new Response(pem) : new Response('busy', { status: 500 });
    }) as typeof fetch;
    const message = await snsMessage({
      Type: 'SubscriptionConfirmation',
      Message: 'You have chosen to subscribe',
      SubscribeURL: 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=t',
      Token: 't',
    });
    expect(await readSes(post(message), [TOPIC], fetchImpl)).toMatchObject({ status: 503 });
  });

  test("refuses a topic not listed, before fetching anything: anyone's topic can be signed", async () => {
    const { fetchImpl, fetched } = snsFetch();
    const message = await snsMessage({
      Type: 'Notification',
      Message: bounce('ses-1'),
      TopicArn: 'arn:aws:sns:us-east-1:999999999999:theirs',
    });
    expect(await readSes(post(message), [TOPIC], fetchImpl)).toMatchObject({ status: 403 });
    expect(fetched).toEqual([]);
  });
});

/* --------------------------------- the host -------------------------------- */

let database: PgliteDatabase;
beforeAll(async () => {
  database = await pgliteDatabase();
}, 30_000);
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  await truncateAll(database.pg);
  await seedUsers(database.client);
});

const contract = defineContract({
  events: {},
  profile: z.strictObject({ email: z.email().optional() }),
  subscriptions: { topics: ['news'] },
});
const receipt = emailTemplate({
  id: 'receipt',
  transactional: true,
  from: 'hi@acme.test',
  title: 'Receipt',
  props: z.strictObject({}),
  subject: 'Receipt',
  preview: {},
  component: () => createElement('p', null, 'paid'),
});
const config = defineConfig({ contract, workflows: [], templates: { email: { receipt } } });

function host(overrides: Partial<JourneyEnv> = {}) {
  const { env } = makeEnv({
    ENVIRONMENT: 'development',
    RESEND_WEBHOOK_SECRET: SECRET,
    SES_FEEDBACK_TOPIC_ARN: TOPIC,
    ...overrides,
  });
  const store = database.store;
  let next = 0;
  const journeyHost = createJourneyHost({
    config,
    messages: () => ({
      send: async () => ({ delivered: true, providerMessageId: `re_${++next}` }),
    }),
    store: () => store,
  });
  const call = async (path: string, body: string, headers: Record<string, string> = {}) => {
    const response = await journeyHost.handle(
      new Request(`https://worker.test${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      }),
      env,
      store
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const sendReceipt = () =>
    call(
      '/messages/email',
      JSON.stringify({ template: 'receipt', userId: 'u1', email: 'ada@acme.test' })
    );
  const resend = async (event: unknown) => {
    const body = JSON.stringify(event);
    return call('/feedback/resend', body, await svixHeaders(body));
  };
  return { call, sendReceipt, resend, store };
}

const copy = async () =>
  (
    await database.client.query<{
      undelivered_reason: string | null;
      unsubscribed_at: unknown;
    }>('SELECT undelivered_reason, unsubscribed_at FROM workflow.message')
  )[0];

describe('POST /feedback/resend', () => {
  test("a hard bounce stops the owner's email with a topic, and marks the copy bounced", async () => {
    const { sendReceipt, resend, store } = host();
    expect((await sendReceipt()).status).toBe(200);
    const response = await resend({
      type: 'email.bounced',
      created_at: '2026-12-01T10:00:00.000Z',
      data: { email_id: 're_1', bounce: { type: 'Permanent' } },
    });
    expect(response).toEqual({ status: 200, body: { ok: true, recorded: 1 } });
    expect(await store.isSuppressed('u1', 'email', 'news')).toBe(true);
    expect(await store.listSuppressions('u1', 'email')).toEqual([null]);
    expect(await copy()).toMatchObject({ undelivered_reason: 'bounced', unsubscribed_at: null });
  });

  test('a complaint records the copy as unsubscribed; a second report changes nothing', async () => {
    const { sendReceipt, resend, store } = host();
    await sendReceipt();
    const complaint = { type: 'email.complained', data: { email_id: 're_1' } };
    expect((await resend(complaint)).body).toEqual({ ok: true, recorded: 1 });
    const first = await copy();
    expect(first?.unsubscribed_at).not.toBeNull();
    expect(first?.undelivered_reason).toBeNull();
    expect((await resend(complaint)).body).toEqual({ ok: true, recorded: 1 });
    expect(await copy()).toEqual(first);
    expect(await store.listSuppressions('u1', 'email')).toEqual([null]);
  });

  test('a recent report of an email not on record is retried: it may have overtaken the send', async () => {
    const { resend, store } = host();
    const response = await resend({ type: 'email.complained', data: { email_id: 're_404' } });
    expect(response).toEqual({
      status: 503,
      body: { error: 'the email is not on record yet', recorded: 0 },
    });
    expect(await store.listSuppressions('u1', 'email')).toEqual([]);
  });

  test('an older report of an email not sent from here is taken and records nothing', async () => {
    const { resend, store } = host();
    const response = await resend({
      type: 'email.complained',
      created_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      data: { email_id: 're_404' },
    });
    expect(response).toEqual({ status: 200, body: { ok: true, recorded: 0 } });
    expect(await store.listSuppressions('u1', 'email')).toEqual([]);
  });

  test('refuses a report it cannot verify, and is off without its secret', async () => {
    const { call, sendReceipt, store } = host();
    await sendReceipt();
    const body = JSON.stringify({ type: 'email.complained', data: { email_id: 're_1' } });
    expect((await call('/feedback/resend', body)).status).toBe(401);
    expect(await store.listSuppressions('u1', 'email')).toEqual([]);
    const off = host({ RESEND_WEBHOOK_SECRET: undefined });
    expect((await off.call('/feedback/resend', body, await svixHeaders(body))).status).toBe(404);
  });
});

describe('the provider id index', () => {
  test('is partial, in the DDL and in the drizzle schema', () => {
    expect(renderPostgresDdl()).toContain(
      'CREATE INDEX IF NOT EXISTS "message_provider_message_id_index" ON "workflow"."message" ("provider_message_id") WHERE "provider_message_id" IS NOT NULL;'
    );
    expect(renderDrizzleSchema()).toContain(
      [
        '    index()',
        '      .on(table.providerMessageId)',
        '      .where(sql`${table.providerMessageId} IS NOT NULL`),',
      ].join('\n')
    );
  });
});

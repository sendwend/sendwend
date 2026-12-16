import { describe, expect, test } from 'vitest';
import * as aws from '../src/aws/index';
import * as cloudflare from '../src/cloudflare/index';
import type { EmailMessage } from '../src/email-sender';
import { isUnanswered } from '../src/engine/retry';
import * as resend from '../src/resend/index';
import * as cloudflareEmail from '../src/transports/cloudflare-email';
import * as transports from '../src/transports/index';
import { ResendSendError, emailTransport } from '../src/transports/resend';
import * as ses from '../src/transports/ses';

/**
 * Resend over plain fetch, and the one name every email transport is exported under: the import
 * path picks the provider.
 */

const email: EmailMessage = {
  from: { email: 'hi@acme.test', name: 'Acme' },
  to: 'ada@example.com',
  replyTo: 'support@acme.test',
  subject: 'Welcome aboard',
  html: '<p>Hi</p>',
  idempotencyKey: 'inst:0',
};

function recordingFetch(response: () => Response) {
  const calls: { url: string; headers: Headers; body: string }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: url instanceof Request ? url.url : url.toString(),
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : '',
    });
    return response();
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const answer = (status: number, body: unknown) => () =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

describe('emailTransport, chosen by import path', () => {
  test('sendwend/aws, sendwend/cloudflare and sendwend/resend each export emailTransport', () => {
    expect(aws).not.toHaveProperty('sesEmailTransport');
    expect(cloudflare).not.toHaveProperty('cloudflareEmailTransport');
    expect(aws.emailTransport).toBe(ses.emailTransport);
    expect(cloudflare.emailTransport).toBe(cloudflareEmail.emailTransport);
    expect(resend.emailTransport).toBe(emailTransport);
    expect(
      new Set([aws.emailTransport, cloudflare.emailTransport, resend.emailTransport]).size
    ).toBe(3);
  });

  test('sendwend/transports carries each one alone, named by provider', () => {
    expect(transports.sesEmailTransport).toBe(aws.emailTransport);
    expect(transports.cloudflareEmailTransport).toBe(cloudflare.emailTransport);
    expect(transports.resendEmailTransport).toBe(resend.emailTransport);
    expect(ses.emailTransport).toBe(aws.emailTransport);
  });
});

describe('emailTransport (Resend)', () => {
  test('posts the finished email to /emails, with the idempotency key as a header', async () => {
    const { calls, fetchImpl } = recordingFetch(answer(200, { id: 'msg_1' }));
    const result = await emailTransport({ apiKey: 're_test', fetch: fetchImpl }).send({
      ...email,
      headers: { 'List-Unsubscribe': '<https://acme.test/u>' },
    });
    expect(result).toEqual({ providerMessageId: 'msg_1' });
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].headers.get('authorization')).toBe('Bearer re_test');
    expect(calls[0].headers.get('idempotency-key')).toBe('inst:0');
    expect(JSON.parse(calls[0].body)).toEqual({
      from: 'Acme <hi@acme.test>',
      to: ['ada@example.com'],
      reply_to: 'support@acme.test',
      subject: 'Welcome aboard',
      html: '<p>Hi</p>',
      headers: { 'List-Unsubscribe': '<https://acme.test/u>' },
    });
  });

  test('a custom endpoint, no reply-to and no headers', async () => {
    const { calls, fetchImpl } = recordingFetch(answer(200, { id: 'x' }));
    const { replyTo: _, ...bare } = email;
    await emailTransport({ apiKey: 'k', endpoint: 'https://resend.test/', fetch: fetchImpl }).send(
      bare
    );
    expect(calls[0].url).toBe('https://resend.test/emails');
    const body = JSON.parse(calls[0].body);
    expect(body).not.toHaveProperty('reply_to');
    expect(body).not.toHaveProperty('headers');
  });

  test('a key longer than Resend takes is sent as its SHA-256', async () => {
    const { calls, fetchImpl } = recordingFetch(answer(200, { id: 'x' }));
    await emailTransport({ apiKey: 'k', fetch: fetchImpl }).send({
      ...email,
      idempotencyKey: 'k'.repeat(300),
    });
    expect(calls[0].headers.get('idempotency-key')).toMatch(/^[0-9a-f]{64}$/);
  });

  test('a 2xx whose body cannot be read took the email', async () => {
    const { fetchImpl } = recordingFetch(answer(200, 'not json'));
    expect(await emailTransport({ apiKey: 'k', fetch: fetchImpl }).send(email)).toEqual({});
  });

  test('refusals: a validation error is final, a rate limit is retried, a spent quota is not', async () => {
    const refuse = async (status: number, name: string) => {
      const { fetchImpl } = recordingFetch(
        answer(status, { statusCode: status, name, message: 'no' })
      );
      return emailTransport({ apiKey: 'k', fetch: fetchImpl })
        .send(email)
        .catch((e: unknown) => e as ResendSendError);
    };
    const invalid = await refuse(422, 'validation_error');
    expect(invalid).toBeInstanceOf(ResendSendError);
    expect(invalid).toMatchObject({
      status: 422,
      retryable: false,
      reason: 'resend_validation_error',
    });
    expect(await refuse(429, 'rate_limit_exceeded')).toMatchObject({ retryable: true });
    expect(await refuse(429, 'daily_quota_exceeded')).toMatchObject({ retryable: false });
    expect(await refuse(409, 'concurrent_idempotent_requests')).toMatchObject({ retryable: true });
    expect(await refuse(500, 'internal_server_error')).toMatchObject({ retryable: true });
  });

  test('no answer at all is an unanswered send', async () => {
    const dropped = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const error = await emailTransport({ apiKey: 'k', fetch: dropped })
      .send(email)
      .catch((e: unknown) => e);
    expect(isUnanswered(error)).toBe(true);
  });

  test('a missing api key fails at creation', () => {
    expect(() => emailTransport({ apiKey: '' })).toThrow(/needs \{ apiKey \}/);
  });
});

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { defineConfig, emailTemplate } from 'sendwend';
import type { EmailMessage } from 'sendwend/transports';
import { describe, expect, test } from 'vitest';
import * as z from 'zod/mini';
import {
  REACT_EMAIL_RELAY,
  TestSendError,
  isRecipient,
  reactEmailRelayTransport,
  readProjectEnv,
  sendTestEmail,
  testSendStatus,
} from '../src/server/test-send';

const providerOf = (env: Record<string, string | undefined>) => testSendStatus(env).provider;

const greeting = emailTemplate({
  id: 'greeting',
  transactional: true,
  from: { email: 'hello@acme.test', name: 'Acme' },
  replyTo: 'support@acme.test',
  title: 'Greeting',
  props: z.strictObject({ name: z.string() }),
  subject: (props: { name: string }) => `Hello ${props.name}`,
  preview: { name: 'Ada' },
  component: (props: { name: string }) => createElement('p', null, `Hi ${props.name}`),
});

const config = defineConfig({
  workflows: [],
  templates: { email: { greetingEmail: greeting } },
  email: { unsubscribeUrl: 'https://acme.test/unsubscribe' },
});

function capture() {
  const sent: EmailMessage[] = [];
  return {
    sent,
    transport: () => ({
      send: async (message: EmailMessage) => {
        sent.push(message);
        return { providerMessageId: 'msg_1' };
      },
    }),
  };
}

describe('test send provider', () => {
  test('the react.email relay without credentials, unless turned off; the first configured one otherwise', () => {
    expect(providerOf({})).toBe('react-email');
    expect(providerOf({ RESEND_API_KEY: '  ' })).toBe('react-email');
    expect(providerOf({ SENDWEND_TEST_RELAY: 'off' })).toBeNull();
    expect(providerOf({ SENDWEND_TEST_RELAY: '0' })).toBeNull();
    expect(providerOf({ RESEND_API_KEY: 're_x' })).toBe('resend');
    expect(providerOf({ CLOUDFLARE_ACCOUNT_ID: 'a' })).toBe('react-email');
    expect(providerOf({ CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' })).toBe(
      'cloudflare'
    );
    expect(
      providerOf({
        AWS_REGION: 'us-east-1',
        AWS_ACCESS_KEY_ID: 'k',
        AWS_SECRET_ACCESS_KEY: 's',
      })
    ).toBe('ses');
  });

  test('SENDWEND_TEST_TRANSPORT picks one of several, and only a configured one', () => {
    const both = { RESEND_API_KEY: 're_x', CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' };
    expect(providerOf(both)).toBe('resend');
    expect(providerOf({ ...both, SENDWEND_TEST_TRANSPORT: 'cloudflare' })).toBe('cloudflare');
    expect(providerOf({ ...both, SENDWEND_TEST_TRANSPORT: 'ses' })).toBeNull();
  });

  test('with no provider, says whether the transport asked for or the relay is why', () => {
    const resend = { RESEND_API_KEY: 're_x' };
    expect(testSendStatus({ ...resend, SENDWEND_TEST_TRANSPORT: 'SES ' })).toEqual({
      provider: null,
      wanted: 'ses',
    });
    expect(testSendStatus({ SENDWEND_TEST_RELAY: 'off' })).toEqual({ provider: null });
    expect(testSendStatus({ ...resend, SENDWEND_TEST_RELAY: 'off' })).toEqual({
      provider: 'resend',
    });
  });

  test('reads .dev.vars and .env files, the process winning', () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'sendwend-test-send-'));
    writeFileSync(resolve(dir, '.dev.vars'), 'RESEND_API_KEY=re_dev\nCLOUDFLARE_ACCOUNT_ID=acc\n');
    writeFileSync(resolve(dir, '.env.local'), 'RESEND_API_KEY=re_local\n');
    const env = readProjectEnv([dir], { CLOUDFLARE_ACCOUNT_ID: 'from-shell' });
    expect(env.RESEND_API_KEY).toBe('re_local');
    expect(env.CLOUDFLARE_ACCOUNT_ID).toBe('from-shell');
  });

  test('one plain address only', () => {
    expect(isRecipient('me@example.com')).toBe(true);
    for (const bad of ['', 'me', 'a@b', 'Me <me@example.com>', 'a@b.co,c@d.co', 42]) {
      expect(isRecipient(bad)).toBe(false);
    }
  });
});

describe('sendTestEmail', () => {
  const env: Record<string, string> = { RESEND_API_KEY: 're_x' };
  const request = { key: 'greeting', to: 'me@example.com', provider: 'resend' };

  test('renders the registered template with the preview props and sends it as the Worker would', async () => {
    const { sent, transport } = capture();
    const result = await sendTestEmail({
      config,
      request,
      env,
      transport,
    });
    expect(result).toEqual({
      provider: 'resend',
      to: 'me@example.com',
      subject: 'Hello Ada',
      providerMessageId: 'msg_1',
    });
    const message = sent[0];
    expect(message.from).toEqual({ email: 'hello@acme.test', name: 'Acme' });
    expect(message.replyTo).toBe('support@acme.test');
    expect(message.html).toContain('Hi Ada');
    expect(message.html.startsWith('<!DOCTYPE html PUBLIC')).toBe(true);
    /* A transactional email has no unsubscribe link, so no List-Unsubscribe either. */
    expect(message.headers).toBeUndefined();
    expect(message.idempotencyKey).toMatch(/^studio-test:/);
  });

  test('sends the page props, with the subject they render', async () => {
    const { sent, transport } = capture();
    const result = await sendTestEmail({
      config,
      request: {
        ...request,
        props: { name: 'Lin' },
      },
      env,
      transport,
    });
    expect(result.subject).toBe('Hello Lin');
    expect(sent[0]?.html).toContain('Hi Lin');
    /* Two clicks are two copies, never de-duplicated by the provider. */
    await sendTestEmail({
      config,
      request,
      env,
      transport,
    });
    expect(sent[0]?.idempotencyKey).not.toBe(sent[1]?.idempotencyKey);
  });

  test('refuses what it cannot send, with the reason', async () => {
    const { sent, transport } = capture();
    const attempt = (asked: Parameters<typeof sendTestEmail>[0]['request'], e = env) =>
      sendTestEmail({ config, request: asked, env: e, transport });
    await expect(attempt(request, { SENDWEND_TEST_RELAY: 'off' })).rejects.toMatchObject({
      status: 412,
    });
    await expect(attempt({ ...request, key: 'nope' })).rejects.toMatchObject({
      status: 404,
    });
    /* The registry's property name is not the template's name: the page sends ids. */
    await expect(attempt({ ...request, key: 'greetingEmail' })).rejects.toMatchObject({
      status: 404,
    });
    const invalid = await attempt({
      ...request,
      props: { name: 1 },
    }).catch((error: unknown) => error);
    expect(invalid).toBeInstanceOf(TestSendError);
    expect((invalid as TestSendError).status).toBe(422);
    expect((invalid as TestSendError).issues?.[0]?.path).toBe('name');
    expect(sent).toEqual([]);
  });

  test('refuses to send through another provider than the page showed', async () => {
    const { sent, transport } = capture();
    /* The key left `.env` while the popover said Resend: the relay must not get the email. */
    await expect(sendTestEmail({ config, request, env: {}, transport })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('now react-email, not resend') as string,
    });
    await expect(
      sendTestEmail({ config, request, env: { SENDWEND_TEST_TRANSPORT: 'resnd' }, transport })
    ).rejects.toMatchObject({
      status: 412,
      message: expect.stringContaining("SENDWEND_TEST_TRANSPORT is 'resnd'") as string,
    });
    expect(sent).toEqual([]);
  });

  test("a provider's refusal comes back as a 502 with its message", async () => {
    await expect(
      sendTestEmail({
        config,
        request,
        env,
        transport: () => ({
          send: () => Promise.reject(new Error('Resend send failed (403 validation_error)')),
        }),
      })
    ).rejects.toMatchObject({ status: 502, message: 'Resend send failed (403 validation_error)' });
  });
});

describe('react.email relay', () => {
  const message: EmailMessage = {
    from: { email: 'hello@acme.test', name: 'Acme' },
    to: 'me@example.com',
    subject: 'Hello',
    html: '<p>Hi</p>',
    idempotencyKey: 'k',
  };

  test("posts what react-email's preview posts: to, subject and html, nothing else", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const transport = reactEmailRelayTransport((async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }) as typeof fetch);
    await transport.send(message);
    expect(calls[0]?.url).toBe(REACT_EMAIL_RELAY);
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      to: 'me@example.com',
      subject: 'Hello',
      html: '<p>Hi</p>',
    });
  });

  test('says when it is rate limited or refuses', async () => {
    const answer = (status: number) =>
      reactEmailRelayTransport(async () => new Response('', { status }));
    await expect(answer(429).send(message)).rejects.toThrow(/too many test sends/);
    await expect(answer(500).send(message)).rejects.toThrow(/refused the email \(500\)/);
  });
});

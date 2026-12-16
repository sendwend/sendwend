import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import {
  type JourneyBatch,
  JourneyClient,
  JourneyQueueError,
  JourneyValidationError,
  cloudflareQueue,
  sqsQueue,
} from '../src/client';
import { VALIDATED_EVENT, defineContract } from '../src/contract';

const pkgRoot = dirname(dirname(fileURLToPath(import.meta.url)));

describe('@sendwend/core package boundaries (S8)', () => {
  test('declares zero runtime dependencies and only zod as peerDependency', () => {
    const pkg = JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toBeUndefined();
    expect(Object.keys(pkg.peerDependencies ?? {})).toEqual(['zod']);
  });
});

describe('defineContract serverEvents (S6d)', () => {
  const contract = defineContract({
    events: {
      page_viewed: z.strictObject({ path: z.string() }),
      app_opened: z.strictObject({}),
    },
    serverEvents: {
      subscription_paid: z.strictObject({
        plan: z.string(),
        amountCents: z.number(),
      }),
      account_verified: z.strictObject({}),
    },
    profile: z.strictObject({
      email: z.email().optional(),
      name: z.string().optional(),
    }),
  });

  test('exposes clientEventNames, serverEventNames, eventNames, and guards', () => {
    expect(contract.clientEventNames).toEqual(['page_viewed', 'app_opened']);
    expect(contract.serverEventNames).toEqual(['subscription_paid', 'account_verified']);
    expect(contract.eventNames).toEqual([
      'page_viewed',
      'app_opened',
      'subscription_paid',
      'account_verified',
    ]);
    expect(contract.isClientEvent('page_viewed')).toBe(true);
    expect(contract.isClientEvent('subscription_paid')).toBe(false);
    expect(contract.isServerEvent('subscription_paid')).toBe(true);
    expect(contract.isServerEvent('page_viewed')).toBe(false);
    expect(contract.isEvent('page_viewed')).toBe(true);
    expect(contract.isEvent('subscription_paid')).toBe(true);
    expect(contract.isEvent('unknown')).toBe(false);
  });

  test('events proxy exposes typed refs for both client and server events', () => {
    expect(contract.events.page_viewed.name).toBe('page_viewed');
    expect(contract.events.subscription_paid.name).toBe('subscription_paid');
  });

  test('forbids overlapping keys between events and serverEvents at runtime', () => {
    expect(() =>
      defineContract({
        events: { dup: z.strictObject({}) },
        serverEvents: { dup: z.strictObject({}) } as never,
        profile: z.strictObject({}),
      })
    ).toThrow(/already declared in events/);
  });

  test('B5b-2: forbids declaring reserved profile.userId and honors Zod object unknown-key semantics', () => {
    expect(() =>
      defineContract({
        events: {},
        profile: z.object({ userId: z.string(), email: z.string().optional() }),
      })
    ).toThrow(/userId.*reserved/i);

    const stripContract = defineContract({
      events: {},
      profile: z.object({ email: z.string().optional(), plan: z.string().optional() }),
    });
    expect(
      stripContract.parseProfilePatch({
        email: 'ada@acme.test',
        extraSecret: 'ignored',
        nested: { a: 1 },
      })
    ).toEqual({ ok: true, data: { email: 'ada@acme.test' } });
    expect(stripContract.parseProfilePatch({ userId: 'u1' })).toMatchObject({
      ok: false,
      issues: [{ path: 'userId' }],
    });

    const looseContract = defineContract({
      events: {},
      profile: z.looseObject({ email: z.string().optional() }),
    });
    expect(
      looseContract.parseProfilePatch({ email: 'ada@acme.test', score: 42, oldKey: null })
    ).toEqual({
      ok: true,
      data: { email: 'ada@acme.test', score: 42, oldKey: null },
    });
    expect(looseContract.parseProfilePatch({ nested: { bad: true } })).toMatchObject({
      ok: false,
      issues: [{ path: 'nested' }],
    });
    expect(looseContract.parseProfilePatch({ badNum: Number.NaN })).toMatchObject({
      ok: false,
      issues: [{ path: 'badNum' }],
    });
  });
});

describe('JourneyClient ergonomics & queue (S6a, S6b, S6c)', () => {
  const contract = defineContract({
    events: {
      ping: z.strictObject({}),
      signup: z.object({
        source: z.string().optional(),
      }),
      purchase: z.strictObject({
        amount: z.number(),
      }),
    },
    serverEvents: {
      refunded: z.strictObject({ reason: z.string() }),
    },
    profile: z.strictObject({
      name: z.string().optional(),
    }),
  });

  test('S6b: payload is optional for empty/default-only events, parsed data is forwarded, and parseEvent returns ValidatedEvent', async () => {
    const sent: unknown[] = [];
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      fetch: async (_url, init) => {
        sent.push(JSON.parse(init?.body as string));
        return Response.json({ events: [] });
      },
    });

    const parsed = contract.parseEvent('purchase', { amount: 42 });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('expected ok');
    expect(parsed.event[VALIDATED_EVENT]).toBe(contract);

    await client.ingest({
      userId: 'u1',
      events: [
        // Empty payload omitted
        { event: 'ping' },
        // Optional-only payload omitted
        { event: 'signup' },
        // Extra unknown field stripped by z.object -> parsed result.data forwarded
        { event: 'signup', payload: { source: 'web', extra: 123 } as never },
        // Branded ValidatedEvent accepted directly without `as never`
        parsed.event,
        // Server event also accepted
        { event: 'refunded', payload: { reason: 'requested' } },
      ],
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      userId: 'u1',
      events: [
        { event: 'ping', payload: {} },
        { event: 'signup', payload: {} },
        { event: 'signup', payload: { source: 'web' } },
        { event: 'purchase', payload: { amount: 42 } },
        { event: 'refunded', payload: { reason: 'requested' } },
      ],
    });
  });

  test('S6a: timeoutMs passes an AbortSignal to fetch and aborts slow responses', async () => {
    let receivedSignal: AbortSignal | null | undefined;
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      timeoutMs: 30,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          receivedSignal = init?.signal;
          init?.signal?.addEventListener('abort', () => {
            reject(
              init.signal?.reason instanceof Error ? init.signal.reason : new Error('aborted')
            );
          });
        }),
    });

    await expect(client.ingest({ userId: 'u1', events: [{ event: 'ping' }] })).rejects.toThrow(
      /abort|timeout/i
    );
    expect(receivedSignal).toBeDefined();
    expect(receivedSignal?.aborted).toBe(true);
  });

  test('S6c: queue(batch) works with cloudflareQueue and validates before sending', async () => {
    const send = vi.fn<(body: unknown) => Promise<void>>(async () => undefined);
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue: cloudflareQueue({ send }),
    });

    await client.queue({
      userId: 'u1',
      events: [{ event: 'signup' }],
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        events: [expect.objectContaining({ event: 'signup', payload: {} })],
      })
    );

    await expect(
      client.queue({
        userId: 'u1',
        events: [{ event: 'purchase', payload: { amount: 'bad' as never } }],
      })
    ).rejects.toBeInstanceOf(JourneyValidationError);
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('S6c: sqsQueue signs SendMessage request with AWS SigV4 (zero dependencies)', async () => {
    const requests: { url: string; headers: Headers; body: string }[] = [];
    const queue = sqsQueue({
      queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/sendwend-ingest',
      region: 'us-east-1',
      credentials: {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      },
      fetch: async (url, init) => {
        requests.push({
          url: typeof url === 'string' ? url : url instanceof URL ? url.href : url.url,
          headers: new Headers(init?.headers),
          body: typeof init?.body === 'string' ? init.body : '',
        });
        return new Response(JSON.stringify({ MessageId: 'm1' }), { status: 200 });
      },
    });
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue,
    });

    await client.queue({ userId: 'u1', events: [{ event: 'ping' }] });

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe('https://sqs.us-east-1.amazonaws.com/');
    expect(requests[0].headers.get('x-amz-target')).toBe('AmazonSQS.SendMessage');
    expect(requests[0].headers.get('content-type')).toBe('application/x-amz-json-1.0');
    expect(requests[0].headers.get('authorization')).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/\d{8}\/us-east-1\/sqs\/aws4_request,/
    );
    const body = JSON.parse(requests[0].body) as { QueueUrl: string; MessageBody: string };
    expect(body.QueueUrl).toBe('https://sqs.us-east-1.amazonaws.com/123456789012/sendwend-ingest');
    expect(JSON.parse(body.MessageBody)).toMatchObject({
      userId: 'u1',
      events: [expect.objectContaining({ event: 'ping', payload: {} })],
    });
  });

  test('queue([...]) validates every batch first, then uses Cloudflare sendBatch in chunks of 100', async () => {
    const send = vi.fn<(body: unknown) => Promise<void>>(async () => undefined);
    const sendBatch = vi.fn<(messages: Iterable<{ body: unknown }>) => Promise<void>>(
      async () => undefined
    );
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue: cloudflareQueue({ send, sendBatch }),
    });

    await expect(
      client.queue([
        { userId: 'u1', events: [{ event: 'ping' }] },
        { userId: 'u2', events: [{ event: 'purchase', payload: { amount: 'bad' as never } }] },
      ])
    ).rejects.toMatchObject({ name: 'JourneyValidationError', index: 1 });
    expect(sendBatch).not.toHaveBeenCalled();

    const inputs = Array.from({ length: 250 }, (_, i) => ({
      userId: `u${i}`,
      events: [{ event: 'ping' as const }],
    }));
    await client.queue(inputs);
    expect(send).not.toHaveBeenCalled();
    expect(sendBatch.mock.calls.map(([m]) => [...m].length)).toEqual([100, 100, 50]);
    const first = [...sendBatch.mock.calls[0][0]][0];
    expect(first.body).toMatchObject({
      userId: 'u0',
      events: [expect.objectContaining({ event: 'ping', id: expect.any(String) })],
    });

    await client.queue([]);
    expect(sendBatch).toHaveBeenCalledTimes(3);
  });

  test('queue([...]) splits Cloudflare batches by size (256 KB)', async () => {
    const sendBatch = vi.fn<(messages: Iterable<{ body: unknown }>) => Promise<void>>(
      async () => undefined
    );
    const client = new JourneyClient({
      origin: 'https://wf.example',
      queue: cloudflareQueue({ send: async () => undefined, sendBatch }),
    });
    const big = 'x'.repeat(100_000);
    await client.queue(
      Array.from({ length: 5 }, (_, i) => ({ userId: `u${i}`, profile: { note: big } }))
    );
    expect(sendBatch.mock.calls.map(([m]) => [...m].length)).toEqual([2, 2, 1]);
  });

  test('queue([...]) calls a plain function transport once per batch, in order', async () => {
    const seen: string[] = [];
    const client = new JourneyClient({
      origin: 'https://wf.example',
      queue: async (batch: JourneyBatch) => {
        if (batch.userId === 'u2') throw new Error('boom');
        seen.push(batch.userId ?? '');
      },
    });
    const error = await client
      .queue([{ userId: 'u1' }, { userId: 'u2' }, { userId: 'u3' }])
      .catch((e: unknown) => e);
    expect(seen).toEqual(['u1']);
    expect(error).toBeInstanceOf(JourneyQueueError);
    expect((error as JourneyQueueError).failed.map((b) => b.userId)).toEqual(['u2', 'u3']);
  });

  test('queue([...]) uses SQS SendMessageBatch in chunks of 10 and reports failed entries', async () => {
    const calls: {
      target: string | null;
      body: { Entries?: { Id: string; MessageBody: string }[] };
    }[] = [];
    const client = new JourneyClient({
      contract,
      origin: 'https://wf.example',
      queue: sqsQueue({
        queueUrl: 'https://sqs.us-east-1.amazonaws.com/123456789012/sendwend-ingest.fifo',
        region: 'us-east-1',
        credentials: { accessKeyId: 'AKID', secretAccessKey: 'SECRET' },
        fetch: async (_url, init) => {
          const body = JSON.parse(init?.body as string) as (typeof calls)[number]['body'];
          calls.push({ target: new Headers(init?.headers).get('x-amz-target'), body });
          const failed =
            calls.length === 2 ? [{ Id: '1', Code: 'InternalError', SenderFault: false }] : [];
          return new Response(JSON.stringify({ Successful: [], Failed: failed }), { status: 200 });
        },
      }),
    });

    const error = await client
      .queue(
        Array.from({ length: 23 }, (_, i) => ({
          userId: `u${i}`,
          events: [{ event: 'ping' as const }],
        }))
      )
      .catch((e: unknown) => e);

    // The second call has a refused entry, so the third chunk is not sent.
    expect(calls.map((c) => c.target)).toEqual([
      'AmazonSQS.SendMessageBatch',
      'AmazonSQS.SendMessageBatch',
    ]);
    expect(calls.map((c) => c.body.Entries?.length)).toEqual([10, 10]);
    expect(calls[0].body.Entries?.[0]).toMatchObject({ Id: '0', MessageGroupId: 'u0' });
    expect(JSON.parse(calls[0].body.Entries?.[3].MessageBody ?? '{}')).toMatchObject({
      userId: 'u3',
    });
    expect(error).toBeInstanceOf(JourneyQueueError);
    expect((error as JourneyQueueError).failed.map((b) => b.userId)).toEqual([
      'u11',
      'u20',
      'u21',
      'u22',
    ]);
  });

  test('S6c: calling queue() without queue configured fails clearly at runtime', async () => {
    const client = new JourneyClient({ contract, origin: 'https://wf.example' });
    await expect(
      (client as unknown as { queue(b: unknown): Promise<void> }).queue({
        userId: 'u1',
        events: [{ event: 'ping' }],
      })
    ).rejects.toThrow(/no queue transport configured/);
  });
});

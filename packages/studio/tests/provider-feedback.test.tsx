// @vitest-environment node
import { describe, expect, test } from 'vitest';
import type { DeliverabilityReport } from '../src/config';
import {
  addFeedback,
  feedbackProvider,
  readSuppressions,
  withFeedback,
} from '../src/server/provider-feedback';

const day = (date: string, sent: number) => ({
  date,
  sent,
  delivered: sent,
  bouncedHard: null,
  bouncedSoft: null,
  complained: null,
  unsubscribed: 0,
  suppressed: 10,
});

const report = (): DeliverabilityReport => ({
  totals: { ...day('', 300), suppressed: 10 },
  days: [day('2026-12-01', 100), day('2026-12-02', 200)],
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('feedbackProvider', () => {
  test('the first configured, unless one is named or feedback is off', () => {
    expect(feedbackProvider({})).toBeNull();
    expect(feedbackProvider({ RESEND_API_KEY: 're_x' })).toBe('resend');
    expect(
      feedbackProvider({
        CLOUDFLARE_ACCOUNT_ID: 'a',
        CLOUDFLARE_API_TOKEN: 't',
        RESEND_API_KEY: 're',
      })
    ).toBe('resend');
    expect(
      feedbackProvider({
        SENDWEND_FEEDBACK_PROVIDER: 'cloudflare',
        CLOUDFLARE_ACCOUNT_ID: 'a',
        CLOUDFLARE_API_TOKEN: 't',
        RESEND_API_KEY: 're',
      })
    ).toBe('cloudflare');
    expect(
      feedbackProvider({ SENDWEND_FEEDBACK_PROVIDER: 'off', RESEND_API_KEY: 're' })
    ).toBeNull();
    expect(
      feedbackProvider({
        AWS_REGION: 'us-east-1',
        AWS_ACCESS_KEY_ID: 'k',
        AWS_SECRET_ACCESS_KEY: 's',
      })
    ).toBe('ses');
  });
});

describe('withFeedback', () => {
  test('counts each address on the day it was added; a soft bounce is in the stock on its day only', () => {
    const filled = withFeedback(
      report(),
      {
        entries: [
          { at: '2026-11-20T00:00:00Z', reason: 'hard_bounce' },
          { at: '2026-12-01T08:00:00Z', reason: 'hard_bounce' },
          { at: '2026-12-01T09:00:00Z', reason: 'complaint' },
          { at: '2026-12-02T09:00:00Z', reason: 'hard_bounce' },
          { at: '2026-12-01T10:00:00Z', reason: 'soft_bounce' },
          { at: '2026-12-02T10:00:00Z', reason: 'soft_bounce' },
        ],
        truncated: false,
        softBounces: true,
      },
      'cloudflare',
      (iso) => iso.slice(0, 10)
    );
    expect(filled.feedback).toEqual({ provider: 'cloudflare', status: 'ok' });
    expect(filled.totals).toMatchObject({
      bouncedHard: 2,
      bouncedSoft: 2,
      complained: 1,
      suppressed: 10 + 5,
    });
    expect(filled.days.map((d) => [d.bouncedHard, d.complained, d.suppressed])).toEqual([
      [1, 1, 14],
      [1, 0, 15],
    ]);
  });

  test('someone opted out by a bounce report is on the provider’s list too, and counts once', () => {
    const base = report();
    const filled = withFeedback(
      { totals: { ...base.totals, suppressedBounced: 1 }, days: base.days },
      {
        entries: [
          { at: '2026-12-01T08:00:00Z', reason: 'hard_bounce' },
          { at: '2026-12-02T08:00:00Z', reason: 'hard_bounce' },
        ],
        truncated: false,
        softBounces: false,
      },
      'resend',
      (iso) => iso.slice(0, 10)
    );
    expect(filled.totals.suppressed).toBe(10 + 2 - 1);
  });

  test('soft bounces stay unknown where the provider does not list them', () => {
    const filled = withFeedback(
      report(),
      { entries: [], truncated: false, softBounces: false },
      'ses',
      (iso) => iso.slice(0, 10)
    );
    expect(filled.totals.bouncedSoft).toBeNull();
    expect(filled.totals.bouncedHard).toBe(0);
  });
});

test('an address suppressed by hand is on the list, but neither a bounce nor a complaint', () => {
  const filled = withFeedback(
    report(),
    {
      entries: [
        { at: '2026-11-20T00:00:00Z', reason: 'manual' },
        { at: '2026-12-01T00:00:00Z', reason: 'hard_bounce' },
        { at: '2026-12-02T00:00:00Z', reason: 'manual' },
      ],
      truncated: false,
      softBounces: false,
    },
    'resend',
    (iso) => iso.slice(0, 10)
  );
  expect(filled.totals.bouncedHard).toBe(1);
  expect(filled.totals.complained).toBe(0);
  expect(filled.days.map((row) => row.suppressed)).toEqual([12, 13]);
  expect(filled.totals.suppressed).toBe(13);
});

describe('readSuppressions', () => {
  test('Resend: every origin, page by page, with its Postgres-style times', async () => {
    const urls: string[] = [];
    const fetchStub = (async (input: URL | string) => {
      const url = new URL(String(input));
      urls.push(`${url.pathname}?${url.searchParams.toString()}`);
      if (url.searchParams.get('origin') === 'bounce' && !url.searchParams.has('after')) {
        return json({
          has_more: true,
          data: [{ id: 's1', created_at: '2026-12-01 08:12:03.412+00' }],
        });
      }
      if (url.searchParams.get('origin') === 'bounce') {
        return json({
          has_more: false,
          data: [{ id: 's2', created_at: '2026-12-02 01:00:00+00' }],
        });
      }
      if (url.searchParams.get('origin') === 'manual') {
        return json({
          has_more: false,
          data: [{ id: 's4', created_at: '2026-12-02 03:00:00+00' }],
        });
      }
      return json({ has_more: false, data: [{ id: 's3', created_at: '2026-12-02 02:00:00+00' }] });
    }) as typeof fetch;
    const list = await readSuppressions(
      'resend',
      { RESEND_API_KEY: 're_x' },
      { fetch: fetchStub, sleep: async () => {} }
    );
    expect(list.entries).toEqual([
      { at: '2026-12-01T08:12:03.412Z', reason: 'hard_bounce' },
      { at: '2026-12-02T01:00:00.000Z', reason: 'hard_bounce' },
      { at: '2026-12-02T02:00:00.000Z', reason: 'complaint' },
      { at: '2026-12-02T03:00:00.000Z', reason: 'manual' },
    ]);
    expect(urls[1]).toContain('after=s1');
  });

  test('Cloudflare: follows the cursor without repeating the filter', async () => {
    const urls: URL[] = [];
    const fetchStub = (async (input: URL | string) => {
      const url = new URL(String(input));
      urls.push(url);
      const reason = url.searchParams.get('reason');
      if (reason === 'hard_bounce') {
        return json({
          result: [{ created_at: '2026-12-01T00:00:00Z', reason: 'hard_bounce' }],
          result_info: { next_cursor: 'c2' },
        });
      }
      if (url.searchParams.get('cursor') === 'c2') {
        return json({
          result: [{ created_at: '2026-12-02T00:00:00Z', reason: 'hard_bounce' }],
          result_info: { next_cursor: null },
        });
      }
      return json({ result: [], result_info: { next_cursor: null } });
    }) as typeof fetch;
    const list = await readSuppressions(
      'cloudflare',
      { CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_API_TOKEN: 't' },
      { fetch: fetchStub }
    );
    expect(list.entries).toHaveLength(2);
    expect(list.softBounces).toBe(true);
    expect(urls[0]?.pathname).toBe('/client/v4/accounts/acc/email/sending/suppressions');
    expect(urls[1]?.searchParams.has('reason')).toBe(false);
  });

  test('SES: signed, epoch seconds, one reason at a time', async () => {
    const auth: string[] = [];
    const reasons: (string | null)[] = [];
    const fetchStub = (async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input));
      auth.push((init?.headers as Record<string, string> | undefined)?.authorization ?? '');
      reasons.push(url.searchParams.get('Reason'));
      expect(url.origin + url.pathname).toBe(
        'https://email.eu-west-1.amazonaws.com/v2/email/suppression/addresses'
      );
      const reason = url.searchParams.get('Reason') ?? '';
      return json({
        SuppressedDestinationSummaries: [
          { EmailAddress: 'a@x.io', Reason: reason, LastUpdateTime: 1_764_547_200 },
        ],
      });
    }) as typeof fetch;
    const list = await readSuppressions(
      'ses',
      { AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: 's' },
      { fetch: fetchStub, sleep: async () => {} }
    );
    expect(auth[0]).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA\//);
    expect(reasons).toEqual(['BOUNCE', 'COMPLAINT']);
    expect(list.entries.map((entry) => entry.reason)).toEqual(['hard_bounce', 'complaint']);
    expect(list.entries[0]?.at).toBe('2025-12-01T00:00:00.000Z');
  });

  test('SES: a second between requests, and a 429 waited out', async () => {
    const waits: number[] = [];
    let calls = 0;
    const fetchStub = (async () => {
      calls += 1;
      if (calls === 2) return json({ message: 'Rate exceeded' }, 429);
      return json({ SuppressedDestinationSummaries: [] });
    }) as typeof fetch;
    const list = await readSuppressions(
      'ses',
      { AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'AKIA', AWS_SECRET_ACCESS_KEY: 's' },
      {
        fetch: fetchStub,
        sleep: async (ms) => {
          waits.push(ms);
        },
      }
    );
    expect(list.entries).toEqual([]);
    expect(calls).toBe(3);
    expect(waits).toEqual([1000, 2000]);
  });

  test('Cloudflare: manual and policy entries are on the list, as neither kind', async () => {
    const fetchStub = (async (input: URL | string) => {
      const reason = new URL(String(input)).searchParams.get('reason');
      return json({
        result:
          reason === 'manual' || reason === 'policy'
            ? [{ created_at: '2026-12-01T00:00:00Z', reason }]
            : [],
        result_info: { next_cursor: null },
      });
    }) as typeof fetch;
    const list = await readSuppressions(
      'cloudflare',
      { CLOUDFLARE_ACCOUNT_ID: 'acc', CLOUDFLARE_API_TOKEN: 't' },
      { fetch: fetchStub }
    );
    expect(list.entries.map((entry) => entry.reason)).toEqual(['manual', 'manual']);
  });

  test('a list of bounces past the cap still lets complaints be read', async () => {
    const origins: (string | null)[] = [];
    let page = 0;
    const fetchStub = (async (input: URL | string) => {
      const url = new URL(String(input));
      origins.push(url.searchParams.get('origin'));
      if (url.searchParams.get('origin') === 'complaint') {
        return json({ has_more: false, data: [{ id: 'c', created_at: '2026-12-02 02:00:00+00' }] });
      }
      if (url.searchParams.get('origin') === 'manual') return json({ has_more: false, data: [] });
      page += 1;
      // A full page every time: the bounces never end
      return json({
        has_more: true,
        data: Array.from({ length: 100 }, (_, i) => ({
          id: `b${page}-${i}`,
          created_at: '2026-12-01 00:00:00+00',
        })),
      });
    }) as typeof fetch;
    const list = await readSuppressions(
      'resend',
      { RESEND_API_KEY: 're_x' },
      { fetch: fetchStub, sleep: async () => {} }
    );
    expect(list.truncated).toBe(true);
    expect(origins.slice(-2)).toEqual(['complaint', 'manual']);
    expect(list.entries.filter((entry) => entry.reason === 'complaint')).toHaveLength(1);
  });
});

describe('addFeedback', () => {
  test('a key that may not read the list is a hint, and the counts stay unknown', async () => {
    const filled = await addFeedback(report(), { RESEND_API_KEY: 're_sending_only' }, 'UTC', {
      fetch: async () => json({ name: 'restricted_api_key' }, 401),
    });
    expect(filled.feedback).toMatchObject({ provider: 'resend', status: 'forbidden' });
    expect(filled.totals.bouncedHard).toBeNull();
  });

  test('a report that already has the counts is left alone', async () => {
    const full = report();
    full.totals.bouncedHard = 1;
    full.totals.complained = 0;
    expect(await addFeedback(full, { RESEND_API_KEY: 're_x' }, 'UTC')).toBe(full);
  });

  test('on a fast-forwarded clock, a bounce lands on its journey day', async () => {
    const fetchStub = (async (input: URL | string) => {
      const url = new URL(String(input));
      return json({
        has_more: false,
        data:
          url.searchParams.get('origin') === 'bounce'
            ? [
                { id: 'a', created_at: '2026-12-02 10:00:00+00' },
                { id: 'b', created_at: '2026-12-02 11:00:00+00' },
              ]
            : [],
      });
    }) as typeof fetch;
    const filled = await addFeedback(
      {
        ...report(),
        // One real hour is a journey day
        journeyClock: {
          now: Date.parse('2026-12-02T12:00:00Z'),
          anchor: Date.parse('2026-12-02T11:00:00Z'),
          scale: 24,
        },
      },
      { RESEND_API_KEY: 're_journey_clock' },
      'UTC',
      { fetch: fetchStub, sleep: async () => {} }
    );
    expect(filled.days.map((row) => row.bouncedHard)).toEqual([1, 1]);
  });

  test('the source’s own time zone cuts the days, not the studio’s', async () => {
    const fetchStub = (async (input: URL | string) =>
      json({
        has_more: false,
        data:
          new URL(String(input)).searchParams.get('origin') === 'bounce'
            ? [{ id: 'a', created_at: '2026-12-02 00:30:00+00' }]
            : [],
      })) as typeof fetch;
    const filled = await addFeedback(
      { ...report(), timeZone: 'UTC' },
      { RESEND_API_KEY: 're_source_zone' },
      'America/Los_Angeles',
      { fetch: fetchStub, sleep: async () => {} }
    );
    expect(filled.days.map((row) => row.bouncedHard)).toEqual([0, 1]);
  });

  test('no provider configured: unchanged', async () => {
    const plain = report();
    expect(await addFeedback(plain, {}, 'UTC')).toBe(plain);
  });
});

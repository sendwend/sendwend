import { signRequest } from '@sendwend/core/sigv4';
import type { DeliverabilityFeedback, DeliverabilityReport } from '../config';
import type { Env } from './test-send-request';

/**
 * Bounces and complaints, read from the email provider. What the receiving servers answered after
 * the provider took a message reaches the provider, which puts every address that bounced for good or complained on its suppression list and refuses to
 * send there again. That list is what is read here — no webhook, no table: Resend's
 * `GET /suppressions`, Cloudflare Email Service's `GET /accounts/{id}/email/sending/suppressions`
 * and SES's `ListSuppressedDestinations`, with the keys the project already sends with (where
 * they may read: a Resend key needs full access, a Cloudflare token Email Sending Read or Write,
 * an SES identity `ses:ListSuppressedDestinations`).
 *
 * Each entry is an address, counted on the day it was added: a bounce of an address already on
 * the list cannot happen, the provider no longer sends there. The list is the provider account's,
 * so mail sent without Sendwend counts too.
 */

export type FeedbackProvider = DeliverabilityFeedback['provider'];

export interface Suppression {
  /** ISO time it was added. */
  at: string;
  /** `manual`: added by hand (Resend); on the list, but neither a bounce nor a complaint. */
  reason: 'hard_bounce' | 'soft_bounce' | 'complaint' | 'manual';
}

export interface SuppressionList {
  entries: Suppression[];
  /** One kind had more than `MAX_ENTRIES`: the rest of it was not read. */
  truncated: boolean;
  /** Whether the provider lists soft bounces at all (Cloudflare does, while they last). */
  softBounces: boolean;
}

/** The key works, but may not read the list: shown as a hint, not as an error. */
export class FeedbackForbiddenError extends Error {}

/**
 * Enough for any list a Studio page should wait for, per reason (bounces, complaints), so a long
 * list of one never leaves another unread; past it the rest of that reason is not read.
 */
export const MAX_ENTRIES = 50_000;

const has = (env: Env, name: string) => (env[name] ?? '').trim() !== '';
const value = (env: Env, name: string) => (env[name] ?? '').trim();

/**
 * The provider whose list is read: `SENDWEND_FEEDBACK_PROVIDER` when set, else the first one
 * configured, in the test send's order (its variables are the same).
 */
export function feedbackProvider(env: Env): FeedbackProvider | null {
  const configured: Record<FeedbackProvider, boolean> = {
    resend: has(env, 'RESEND_API_KEY'),
    cloudflare: has(env, 'CLOUDFLARE_ACCOUNT_ID') && has(env, 'CLOUDFLARE_API_TOKEN'),
    ses:
      (has(env, 'AWS_REGION') || has(env, 'AWS_DEFAULT_REGION')) &&
      has(env, 'AWS_ACCESS_KEY_ID') &&
      has(env, 'AWS_SECRET_ACCESS_KEY'),
  };
  const wanted = value(env, 'SENDWEND_FEEDBACK_PROVIDER').toLowerCase();
  if (wanted === 'off' || wanted === 'none') return null;
  if (wanted === 'resend' || wanted === 'cloudflare' || wanted === 'ses') {
    return configured[wanted] ? wanted : null;
  }
  return (['resend', 'cloudflare', 'ses'] as const).find((p) => configured[p]) ?? null;
}

interface Options {
  fetch?: typeof fetch;
  /** Between pages, for a provider with a low rate limit (Resend: 2 a second). */
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) =>
  new Promise<void>((done) => {
    setTimeout(done, ms);
  });

async function readJson(response: Response, provider: string): Promise<unknown> {
  if (response.status === 401 || response.status === 403) {
    const text = await response.text().catch(() => '');
    throw new FeedbackForbiddenError(`${provider} ${response.status}: ${text.slice(0, 300)}`);
  }
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`${provider} answered ${response.status}: ${text.slice(0, 300)}`);
  }
  return response.json();
}

/** Resend timestamps are Postgres' text form: `2026-10-07 08:12:03.412+00`. */
const isoOf = (raw: string) => {
  const parsed = Date.parse(raw.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
};

async function resendList(env: Env, options: Options): Promise<SuppressionList> {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? wait;
  const entries: Suppression[] = [];
  let truncated = false;
  for (const origin of ['bounce', 'complaint', 'manual'] as const) {
    let after: string | undefined;
    let read = 0;
    for (;;) {
      const url = new URL('https://api.resend.com/suppressions');
      url.searchParams.set('limit', '100');
      url.searchParams.set('origin', origin);
      if (after !== undefined) url.searchParams.set('after', after);
      const page = (await readJson(
        await fetchImpl(url, {
          headers: { authorization: `Bearer ${value(env, 'RESEND_API_KEY')}` },
        }),
        'Resend'
      )) as { data?: { id: string; created_at: string }[]; has_more?: boolean };
      const data = page.data ?? [];
      for (const row of data) {
        const at = isoOf(row.created_at);
        if (at !== null) {
          entries.push({
            at,
            reason:
              origin === 'bounce' ? 'hard_bounce' : origin === 'complaint' ? 'complaint' : 'manual',
          });
        }
      }
      read += data.length;
      if (page.has_more !== true || data.length === 0) break;
      if (read >= MAX_ENTRIES) {
        truncated = true;
        break;
      }
      after = data.at(-1)?.id;
      await sleep(550);
    }
  }
  return { entries, truncated, softBounces: false };
}

async function cloudflareList(env: Env, options: Options): Promise<SuppressionList> {
  const fetchImpl = options.fetch ?? fetch;
  const entries: Suppression[] = [];
  let truncated = false;
  const account = encodeURIComponent(value(env, 'CLOUDFLARE_ACCOUNT_ID'));
  // `manual` and `policy` entries block sending too: on the list, but no bounce or complaint
  for (const reason of ['hard_bounce', 'soft_bounce', 'complaint', 'manual', 'policy'] as const) {
    let cursor: string | undefined;
    let read = 0;
    for (;;) {
      const url = new URL(
        `https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/suppressions`
      );
      url.searchParams.set('per_page', '1000');
      // A cursor carries the filters that produced it
      if (cursor === undefined) url.searchParams.set('reason', reason);
      else url.searchParams.set('cursor', cursor);
      const page = (await readJson(
        await fetchImpl(url, {
          headers: { authorization: `Bearer ${value(env, 'CLOUDFLARE_API_TOKEN')}` },
        }),
        'Cloudflare'
      )) as {
        result?: { created_at: string; reason: string }[];
        result_info?: { next_cursor?: string | null };
      };
      for (const row of page.result ?? []) {
        if (row.reason === reason) {
          entries.push({ at: row.created_at, reason: reason === 'policy' ? 'manual' : reason });
        }
      }
      read += page.result?.length ?? 0;
      const next = page.result_info?.next_cursor;
      if (next === null || next === undefined || next === '') break;
      if (read >= MAX_ENTRIES) {
        truncated = true;
        break;
      }
      cursor = next;
    }
  }
  return { entries, truncated, softBounces: true };
}

/** SES allows one request a second for actions other than sending; a 429 is waited out. */
const SES_PACE_MS = 1000;
const SES_RETRIES = 3;

async function sesList(env: Env, options: Options): Promise<SuppressionList> {
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? wait;
  let requests = 0;
  const paced = async (url: URL, headers: Record<string, string>) => {
    for (let attempt = 0; ; attempt += 1) {
      if (requests > 0) await sleep(SES_PACE_MS * 2 ** attempt);
      requests += 1;
      const response = await fetchImpl(url, { headers });
      if (response.status !== 429 || attempt >= SES_RETRIES) return response;
    }
  };
  const region = value(env, 'AWS_REGION') || value(env, 'AWS_DEFAULT_REGION');
  const sessionToken = value(env, 'AWS_SESSION_TOKEN');
  const credentials = {
    accessKeyId: value(env, 'AWS_ACCESS_KEY_ID'),
    secretAccessKey: value(env, 'AWS_SECRET_ACCESS_KEY'),
    ...(sessionToken === '' ? {} : { sessionToken }),
  };
  const entries: Suppression[] = [];
  let truncated = false;
  // One reason at a time, so a long list of bounces cannot leave complaints unread
  for (const reason of ['BOUNCE', 'COMPLAINT'] as const) {
    let token: string | undefined;
    let read = 0;
    for (;;) {
      const url = new URL(`https://email.${region}.amazonaws.com/v2/email/suppression/addresses`);
      url.searchParams.set('PageSize', '1000');
      url.searchParams.set('Reason', reason);
      if (token !== undefined) url.searchParams.set('NextToken', token);
      const headers = await signRequest({
        method: 'GET',
        url: url.toString(),
        credentials,
        region,
        service: 'ses',
      });
      const page = (await readJson(await paced(url, headers), 'SES')) as {
        SuppressedDestinationSummaries?: { LastUpdateTime: number | string; Reason: string }[];
        NextToken?: string;
      };
      const rows = page.SuppressedDestinationSummaries ?? [];
      for (const row of rows) {
        const at =
          typeof row.LastUpdateTime === 'number'
            ? new Date(row.LastUpdateTime * 1000).toISOString()
            : row.LastUpdateTime;
        // SES suppresses hard bounces only
        entries.push({ at, reason: row.Reason === 'COMPLAINT' ? 'complaint' : 'hard_bounce' });
      }
      read += rows.length;
      if (page.NextToken === undefined || page.NextToken === '') break;
      if (read >= MAX_ENTRIES) {
        truncated = true;
        break;
      }
      token = page.NextToken;
    }
  }
  return { entries, truncated, softBounces: false };
}

export function readSuppressions(
  provider: FeedbackProvider,
  env: Env,
  options: Options = {}
): Promise<SuppressionList> {
  switch (provider) {
    case 'resend':
      return resendList(env, options);
    case 'cloudflare':
      return cloudflareList(env, options);
    case 'ses':
      return sesList(env, options);
  }
}

/**
 * The report with the provider's bounces and complaints in it: each day's count of addresses
 * added that day, and the list's size at each day's end added to the engine's own opt-outs. A
 * figure the source already reported is kept, never overwritten.
 */
export function withFeedback(
  report: DeliverabilityReport,
  list: SuppressionList,
  provider: FeedbackProvider,
  dayOf: (iso: string) => string
): DeliverabilityReport {
  const added = new Map<
    string,
    { hard: number; soft: number; complaint: number; manual: number }
  >();
  for (const entry of list.entries) {
    const day = dayOf(entry.at);
    const counts = added.get(day) ?? { hard: 0, soft: 0, complaint: 0, manual: 0 };
    if (entry.reason === 'hard_bounce') counts.hard += 1;
    else if (entry.reason === 'soft_bounce') counts.soft += 1;
    else if (entry.reason === 'complaint') counts.complaint += 1;
    else counts.manual += 1;
    added.set(day, counts);
  }
  /* A soft bounce blocks sending only until it expires (Cloudflare: about a day), so it is in the
     stock on the day it was added and not after. */
  const lasting = (end: string) => {
    let total = 0;
    for (const [day, counts] of added) {
      if (day <= end) total += counts.hard + counts.complaint + counts.manual;
      if (day === end) total += counts.soft;
    }
    return total;
  };
  const fill = <T extends DeliverabilityReport['totals']>(
    row: T,
    days: string[],
    end: string
  ): T => {
    const sum = (key: 'hard' | 'soft' | 'complaint') =>
      days.reduce((total, day) => total + (added.get(day)?.[key] ?? 0), 0);
    return {
      ...row,
      bouncedHard: row.bouncedHard ?? sum('hard'),
      bouncedSoft: row.bouncedSoft ?? (list.softBounces ? sum('soft') : null),
      complained: row.complained ?? sum('complaint'),
      suppressed: row.suppressed + Math.max(0, lasting(end) - (row.suppressedBounced ?? 0)),
    };
  };
  const dates = report.days.map((day) => day.date);
  const last = dates.at(-1) ?? '';
  return {
    ...report,
    totals: fill(report.totals, dates, last),
    days: report.days.map((day) => fill(day, [day.date], day.date)),
    feedback: { provider, status: 'ok', ...(list.truncated ? { truncated: true } : {}) },
  };
}

/** Whether a report still lacks what a provider would add. */
export const needsFeedback = (report: DeliverabilityReport) =>
  report.totals.bouncedHard === null || report.totals.complained === null;

/** `YYYY-MM-DD` of an instant in a time zone. */
export const dayIn = (timeZone: string) => {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (iso: string) => format.format(new Date(iso));
};

/** How long a provider's list is reused: reading a long one takes a while (Resend: 100 a page). */
const LIST_TTL_MS = 10 * 60_000;
const lists = new Map<string, { at: number; list: Promise<SuppressionList> }>();

/** One list per provider account, while it is fresh; a failed read is not kept. */
function cachedList(provider: FeedbackProvider, env: Env, options: Options) {
  const account =
    provider === 'resend'
      ? value(env, 'RESEND_API_KEY').slice(-8)
      : provider === 'cloudflare'
        ? value(env, 'CLOUDFLARE_ACCOUNT_ID')
        : `${value(env, 'AWS_REGION') || value(env, 'AWS_DEFAULT_REGION')}:${value(env, 'AWS_ACCESS_KEY_ID')}`;
  const key = `${provider}:${account}`;
  const cached = lists.get(key);
  if (cached !== undefined && Date.now() - cached.at < LIST_TTL_MS) return cached.list;
  const list = readSuppressions(provider, env, options);
  lists.set(key, { at: Date.now(), list });
  list.catch(() => lists.delete(key));
  return list;
}

/**
 * The stats endpoint's step for `deliverability`: a report that lacks bounces and complaints gets
 * them from the provider the environment configures. A key that may not read the list, or a
 * provider that does not answer, leaves them unknown and says why in `feedback`.
 */
export async function addFeedback(
  report: DeliverabilityReport,
  env: Env,
  timeZone: string,
  options: Options = {}
): Promise<DeliverabilityReport> {
  if (!needsFeedback(report)) return report;
  const provider = feedbackProvider(env);
  if (provider === null) return report;
  try {
    const list = await cachedList(provider, env, options);
    /* The zone the source cut its days in, where it says; the studio's otherwise. */
    const day = dayIn(report.timeZone ?? timeZone);
    const clock = report.journeyClock;
    /* On a fast-forwarded clock, a real instant is moved to its journey day first. */
    const dayOf =
      clock === undefined
        ? day
        : (iso: string) =>
            day(new Date(clock.now - (clock.anchor - Date.parse(iso)) * clock.scale).toISOString());
    return withFeedback(report, list, provider, dayOf);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ...report,
      feedback: {
        provider,
        status: error instanceof FeedbackForbiddenError ? 'forbidden' : 'failed',
        message,
      },
    };
  }
}

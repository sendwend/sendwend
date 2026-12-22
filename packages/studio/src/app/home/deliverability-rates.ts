import type { EmailTemplate } from 'sendwend';
import type { BadgeTone } from '../../components/badge';
import type { DeliverabilityTotals } from '../../config';

/** Deliverability's numbers: the rates, the providers' limits, a sender's standing and domains. */

/**
 * Null: nothing sent (or delivered) to measure against, or no count reported, neither of which is
 * a zero rate.
 */
export const share = (part: number | null, whole: number) =>
  part === null || whole === 0 ? null : part / whole;

/** Hard and soft together; soft alone may go unreported (only Cloudflare lists them). */
export const bounceRate = (row: DeliverabilityTotals) =>
  share(row.bouncedHard === null ? null : row.bouncedHard + (row.bouncedSoft ?? 0), row.sent);
export const hardBounceRate = (row: DeliverabilityTotals) => share(row.bouncedHard, row.sent);
export const softBounceRate = (row: DeliverabilityTotals) => share(row.bouncedSoft, row.sent);
export const complaintRate = (row: DeliverabilityTotals) => share(row.complained, row.delivered);
export const unsubscribeRate = (row: DeliverabilityTotals) =>
  share(row.unsubscribed, row.delivered);

/**
 * The lines mailbox providers hold a sender to. Hard bounces are what SES rates a sender on (it
 * reviews an account from 5% and may pause it from 10%); complaints are what Gmail and Yahoo do
 * (stay under 0.1%, never reach 0.3%). Below the first mark of both is good, past the second of
 * either is a risk, anything between is worth watching.
 */
export const LIMITS = {
  hardBounce: { watch: 0.02, risk: 0.05 },
  complaint: { watch: 0.001, risk: 0.003 },
} as const;

export type Standing = 'good' | 'watch' | 'risk';

export type Limit = { watch: number; risk: number };
export const levelOf = (value: number | null, limit: Limit): Standing | null =>
  value === null ? null : value >= limit.risk ? 'risk' : value >= limit.watch ? 'watch' : 'good';

export const RANK: Record<Standing, number> = { good: 0, watch: 1, risk: 2 };

export function standing(totals: DeliverabilityTotals): Standing | null {
  const levels = [
    levelOf(hardBounceRate(totals), LIMITS.hardBounce),
    levelOf(complaintRate(totals), LIMITS.complaint),
  ].filter((level) => level !== null);
  if (levels.length === 0) return null;
  return levels.reduce((worst, level) => (RANK[level] > RANK[worst] ? level : worst));
}

export const TONE: Record<Standing, BadgeTone> = { good: 'green', watch: 'amber', risk: 'red' };

/** Rates this small need a second decimal: 0.04% and 0.4% are a world apart for complaints. */
export const fine = (value: number) => `${(value * 100).toFixed(2)}%`;
/** A limit as the providers write it: 5%, 0.3%. */
export const limit = (value: number) => `${Number((value * 100).toFixed(2))}%`;

/** `Name <hello@acme.io>`, `hello@acme.io` or `{ email }` → `acme.io`. */
export function domainOf(address: EmailTemplate['from']): string | undefined {
  const raw = typeof address === 'string' ? address : address.email;
  const email = /<([^>]+)>/.exec(raw)?.[1] ?? raw;
  const at = email.lastIndexOf('@');
  return at === -1
    ? undefined
    : email
        .slice(at + 1)
        .trim()
        .toLowerCase() || undefined;
}

/** Every domain the email templates send from, sorted. */
export function senderDomains(emails: Record<string, EmailTemplate>): string[] {
  const domains = Object.values(emails)
    .map((template) => domainOf(template.from))
    .filter((domain) => domain !== undefined);
  return [...new Set(domains)].sort();
}

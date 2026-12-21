import { resolveTxt } from 'node:dns/promises';
import type { DomainAuth, DomainCheck } from '../config';

/**
 * The TXT records at a name, each joined from its strings: none when the name exists without
 * any, null when the name does not exist at all (NXDOMAIN). Anything else (no network, a
 * resolver timing out) throws: it says nothing about the domain.
 */
export type TxtLookup = (name: string) => Promise<string[] | null>;

export const systemTxt: TxtLookup = async (name) => {
  try {
    return (await resolveTxt(name)).map((parts) => parts.join(''));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENODATA') return [];
    if (code === 'ENOTFOUND') return null;
    throw error;
  }
};

/**
 * Where the usual providers publish their DKIM key: Resend (`resend`), Google Workspace
 * (`google`), Microsoft 365 (`selector1`, `selector2`), SendGrid (`s1`, `s2`), Mailchimp (`k1`),
 * Postmark (`pm`), Mailgun (`mx`, `smtp`, `mailo`) and the generic names. Amazon SES's Easy DKIM
 * selectors are tokens of the account's own, which no list can guess: there DKIM reads unknown.
 */
export const COMMON_DKIM_SELECTORS = [
  'resend',
  'google',
  'selector1',
  'selector2',
  's1',
  's2',
  'k1',
  'pm',
  'mx',
  'smtp',
  'mailo',
  'default',
  'dkim',
  'mail',
] as const;

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

/** A domain the lookup may be asked about: a plain hostname, never an address or a URL. */
export function isDomain(value: string): boolean {
  return HOSTNAME.test(value);
}

const tag = (record: string, name: string) =>
  record
    .split(';')
    .map((part) => part.trim().split('='))
    .find(([key]) => key.trim().toLowerCase() === name)?.[1]
    ?.trim()
    .toLowerCase();

/**
 * SPF: exactly one `v=spf1` record (two is a permanent error to every receiver), ending in a
 * fail (`-all`) or soft fail (`~all`). `+all` lets anyone send as the domain, `?all` says
 * nothing, and a record with no `all` at all is neutral too.
 */
export function checkSpf(records: string[]): DomainCheck {
  const spf = records.filter((record) => /^v=spf1(\s|$)/i.test(record));
  if (spf.length === 0) return { status: 'fail', reason: 'missing' };
  if (spf.length > 1) return { status: 'fail', reason: 'multiple', record: spf.join(' | ') };
  const [record] = spf as [string];
  const all = /(^|\s)([-~+?]?)all(\s|$)/i.exec(record)?.[2];
  // A bare `all` has the default qualifier, `+`
  if (all === '+' || all === '') return { status: 'fail', reason: 'allowsAnyone', record };
  if (all === undefined || all === '?') return { status: 'warn', reason: 'neutral', record };
  return { status: 'pass', record };
}

/**
 * DMARC at `_dmarc.<domain>`: Gmail and Yahoo require one from bulk senders, `p=none` included;
 * only `quarantine` or `reject` tells receivers to act on a message that fails. `inherited`: the
 * record is a parent domain's (the DNS tree walk of RFC 9989), whose `sp=` applies to its
 * subdomains when it has one.
 */
export function checkDmarc(records: string[], inherited = false): DomainCheck {
  const dmarc = records.filter((record) => /^v=DMARC1(\s*;|$)/i.test(record));
  if (dmarc.length === 0) return { status: 'fail', reason: 'missing' };
  if (dmarc.length > 1) return { status: 'fail', reason: 'multiple', record: dmarc.join(' | ') };
  const [record] = dmarc as [string];
  const policy = (inherited ? tag(record, 'sp') : undefined) ?? tag(record, 'p');
  if (policy === 'reject' || policy === 'quarantine') return { status: 'pass', record };
  if (policy === 'none') return { status: 'warn', reason: 'monitorOnly', record };
  return { status: 'fail', reason: 'invalid', record };
}

/** How many labels up the DMARC walk goes, as RFC 9989 bounds it. */
const DMARC_WALK_LIMIT = 8;

/**
 * The DMARC record that applies to a domain: its own, else the nearest parent's, below the
 * top-level domain. Null-safe on names that do not exist.
 */
async function findDmarc(
  domain: string,
  lookup: TxtLookup
): Promise<{ records: string[]; inherited: boolean }> {
  const labels = domain.split('.');
  for (let i = 0; i < Math.min(labels.length - 1, DMARC_WALK_LIMIT); i += 1) {
    const name = labels.slice(i).join('.');
    const records = ((await lookup(`_dmarc.${name}`)) ?? []).filter((record) =>
      /^v=DMARC1(\s*;|$)/i.test(record)
    );
    if (records.length > 0) return { records, inherited: i > 0 };
  }
  return { records: [], inherited: false };
}

/** A DKIM key record: `v=DKIM1` or a public key (`p=`), and not a revoked one (an empty `p=`). */
const isDkimKey = (record: string) => {
  const key = tag(record, 'p');
  return (/^v=DKIM1(\s*;|$)/i.test(record) || key !== undefined) && key !== '';
};

/**
 * Receivers check SPF at the envelope sender's domain, which need not be the From address's:
 * Resend's default Return-Path is `send.<domain>`. With no SPF at the From domain, that one is
 * tried; with none there either, the envelope domain is not known here, so SPF is `unknown`, not
 * a failure (a provider may send from a bounce domain of its own).
 */
async function envelopeSpf(
  domain: string,
  root: string[],
  lookup: TxtLookup
): Promise<DomainCheck> {
  const atFrom = checkSpf(root);
  if (atFrom.reason !== 'missing') return atFrom;
  const atSend = checkSpf((await lookup(`send.${domain}`)) ?? []);
  return atSend.reason === 'missing' ? { status: 'unknown', reason: 'missing' } : atSend;
}

/**
 * Every domain the project's email templates send from, checked for SPF, DKIM and DMARC. DKIM is
 * a pass on the first selector that has a key; with none found it is `unknown`, not a failure:
 * the key may sit under a selector nobody listed.
 */
export async function checkDomain(
  domain: string,
  options: { selectors?: readonly string[]; lookup?: TxtLookup } = {}
): Promise<DomainAuth> {
  const lookup = options.lookup ?? systemTxt;
  const selectors = [...new Set([...(options.selectors ?? []), ...COMMON_DKIM_SELECTORS])];
  const [root, dmarc] = await Promise.all([lookup(domain), findDmarc(domain, lookup)]);
  /* A domain that does not exist has no records to judge; more likely, this resolver is not
     reaching the real DNS. Either way, a row of fails would be the wrong answer. */
  if (root === null) throw new Error(`${domain} does not resolve`);
  const keys = await Promise.all(
    selectors.map(async (selector) => ({
      selector,
      records: (await lookup(`${selector}._domainkey.${domain}`)) ?? [],
    }))
  );
  const found = keys.find(({ records }) => records.some(isDkimKey));
  return {
    domain,
    spf: await envelopeSpf(domain, root, lookup),
    dkim:
      found === undefined
        ? { status: 'unknown', reason: 'noSelector' }
        : { status: 'pass', selector: found.selector },
    dmarc: checkDmarc(dmarc.records, dmarc.inherited),
    checkedAt: new Date().toISOString(),
  };
}

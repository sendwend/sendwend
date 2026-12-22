// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { checkDmarc, checkDomain, checkSpf, isDomain } from '../src/server/domain-auth';

describe('checkSpf', () => {
  test.each([
    [[], 'fail', 'missing'],
    [['v=spf1 include:amazonses.com ~all'], 'pass', undefined],
    [['v=spf1 include:_spf.resend.com -all'], 'pass', undefined],
    [['v=spf1 +all'], 'fail', 'allowsAnyone'],
    // No qualifier is the default one, +
    [['v=spf1 all'], 'fail', 'allowsAnyone'],
    [['v=spf1 include:x all'], 'fail', 'allowsAnyone'],
    [['v=spf1 include:x ?all'], 'warn', 'neutral'],
    [['v=spf1 include:x'], 'warn', 'neutral'],
    [['v=spf1 -all', 'v=spf1 ~all'], 'fail', 'multiple'],
    [['google-site-verification=abc'], 'fail', 'missing'],
  ] as const)('%j → %s', (records, status, reason) => {
    const check = checkSpf([...records]);
    expect(check.status).toBe(status);
    expect(check.reason).toBe(reason);
  });
});

describe('checkDmarc', () => {
  test.each([
    [[], 'fail', 'missing'],
    [['v=DMARC1; p=reject; rua=mailto:d@x.io'], 'pass', undefined],
    [['v=DMARC1; p=quarantine'], 'pass', undefined],
    [['v=DMARC1; p=none'], 'warn', 'monitorOnly'],
    [['v=DMARC1; rua=mailto:d@x.io'], 'fail', 'invalid'],
  ] as const)('%j → %s', (records, status, reason) => {
    const check = checkDmarc([...records]);
    expect(check.status).toBe(status);
    expect(check.reason).toBe(reason);
  });
});

describe('checkDomain', () => {
  const zone: Record<string, string[]> = {
    'acme.io': ['v=spf1 include:_spf.resend.com ~all'],
    '_dmarc.acme.io': ['v=DMARC1; p=none'],
    'resend._domainkey.acme.io': ['p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ'],
    'google._domainkey.acme.io': ['v=DKIM1; p='],
  };
  const lookup = async (name: string) => zone[name] ?? (name === 'gone.io' ? null : []);

  test('every check, DKIM found under a known selector', async () => {
    const auth = await checkDomain('acme.io', { lookup });
    expect(auth.spf.status).toBe('pass');
    expect(auth.dkim).toEqual({ status: 'pass', selector: 'resend' });
    expect(auth.dmarc).toMatchObject({ status: 'warn', reason: 'monitorOnly' });
  });

  test('SPF at Resend’s send. Return-Path counts; with none anywhere it is unknown', async () => {
    const resend = await checkDomain('r.io', {
      lookup: async (name) =>
        name === 'send.r.io' ? ['v=spf1 include:amazonses.com ~all'] : name === 'r.io' ? [] : [],
    });
    expect(resend.spf).toMatchObject({ status: 'pass' });
    const none = await checkDomain('n.io', { lookup: async () => [] });
    expect(none.spf).toEqual({ status: 'unknown', reason: 'missing' });
  });

  test('a revoked key (empty p=) or none (no p=) is no key; nothing found is unknown, not a fail', async () => {
    const auth = await checkDomain('other.io', {
      lookup: async (name) =>
        name === 'google._domainkey.other.io'
          ? ['v=DKIM1; p=']
          : name === 'resend._domainkey.other.io'
            ? ['v=DKIM1; k=rsa']
            : [],
    });
    expect(auth.dkim).toEqual({ status: 'unknown', reason: 'noSelector' });
  });

  test('a subdomain without its own DMARC takes its parent’s, sp= first', async () => {
    const parent: Record<string, string[]> = {
      'mail.acme.io': ['v=spf1 include:amazonses.com ~all'],
      '_dmarc.acme.io': ['v=DMARC1; p=reject; sp=none'],
    };
    const auth = await checkDomain('mail.acme.io', {
      lookup: async (name) => parent[name] ?? [],
    });
    expect(auth.dmarc).toMatchObject({ status: 'warn', reason: 'monitorOnly' });
    const own = await checkDomain('mail.acme.io', {
      lookup: async (name) =>
        name === '_dmarc.mail.acme.io' ? ['v=DMARC1; p=quarantine'] : (parent[name] ?? []),
    });
    expect(own.dmarc.status).toBe('pass');
  });

  test('a domain that does not resolve throws instead of failing every check', async () => {
    await expect(checkDomain('gone.io', { lookup })).rejects.toThrow('does not resolve');
  });

  test('isDomain takes hostnames only', () => {
    expect(isDomain('mail.acme.io')).toBe(true);
    expect(isDomain('acme')).toBe(false);
    expect(isDomain('a@acme.io')).toBe(false);
    expect(isDomain('http://acme.io')).toBe(false);
  });
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { EmailTemplate } from 'sendwend';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  Deliverability,
  DeliverabilityBanner,
  DeliverabilityStatus,
} from '../src/app/home/deliverability';
import { domainOf, senderDomains, standing } from '../src/app/home/deliverability-rates';
import type { DeliverabilityReport, DeliverabilityTotals, DomainAuth } from '../src/config';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const totals = (over: Partial<DeliverabilityTotals> = {}): DeliverabilityTotals => ({
  sent: 10_000,
  delivered: 9_900,
  bouncedHard: 50,
  bouncedSoft: 10,
  complained: 2,
  unsubscribed: 20,
  suppressed: 400,
  ...over,
});

const reportOf = (row: DeliverabilityTotals, extra: Partial<DeliverabilityReport> = {}) => ({
  totals: row,
  days: [{ ...row, date: '2026-12-01' }],
  ...extra,
});

const auth: DomainAuth = {
  domain: 'acme.io',
  spf: { status: 'pass', record: 'v=spf1 include:_spf.resend.com ~all' },
  dkim: { status: 'pass', selector: 'resend' },
  dmarc: { status: 'fail', reason: 'missing' },
  checkedAt: '2026-12-21T09:00:00.000Z',
};

const emails = {
  welcome: { from: { email: 'hello@acme.io', name: 'Acme' } },
} as unknown as Record<string, EmailTemplate>;

/** As Home lays them out: the banner opens the status. */
function Page({ source }: { source: (() => DeliverabilityReport) | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DeliverabilityBanner source={source} emails={emails} onOpen={() => setOpen(true)} />
      <DeliverabilityStatus source={source} emails={emails} open={open} setOpen={setOpen} />
      {source !== undefined && <Deliverability source={source} />}
    </>
  );
}

function mount(source: (() => DeliverabilityReport) | undefined, dns: DomainAuth = auth) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(dns), { status: 200 }))
  );
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Page source={source} />
    </QueryClientProvider>
  );
}

describe('standing', () => {
  test('the worse of hard bounces and complaints decides', () => {
    expect(standing(totals())).toBe('good');
    expect(standing(totals({ bouncedHard: 300 }))).toBe('watch');
    expect(standing(totals({ complained: 40 }))).toBe('risk');
    expect(standing(totals({ bouncedHard: null, complained: null }))).toBeNull();
    expect(standing(totals({ sent: 0, delivered: 0 }))).toBeNull();
  });
});

test('sending domains come from every template’s from, once each', () => {
  expect(domainOf('Acme <Hello@Acme.io>')).toBe('acme.io');
  expect(domainOf('hello@acme.io')).toBe('acme.io');
  expect(domainOf({ email: 'a@mail.acme.io' })).toBe('mail.acme.io');
  expect(
    senderDomains({
      a: { from: 'a@b.io' },
      b: { from: { email: 'x@a.io' } },
      c: { from: 'Z <z@b.io>' },
    } as unknown as Record<string, EmailTemplate>)
  ).toEqual(['a.io', 'b.io']);
});

describe('Deliverability', () => {
  test('a rate past its limit and a missing DMARC are alerts', async () => {
    mount(() => reportOf(totals({ complained: 40 })));
    expect(await screen.findByText(/Spam complaints are at 0\.40%, past 0\.3%/)).toBeTruthy();
    expect(await screen.findByText(/acme\.io DMARC: No record/)).toBeTruthy();
    // What is left to set up outranks the standing on the button
    expect(screen.getByRole('button', { name: /Sending.*1 to fix/ })).toBeTruthy();
  });

  test('a key that may only send is a hint on what to change, not an error', async () => {
    mount(() =>
      reportOf(totals({ bouncedHard: null, complained: null }), {
        feedback: { provider: 'resend', status: 'forbidden', message: 'restricted_api_key' },
      })
    );
    expect(await screen.findByText('2 things left to set up for sending')).toBeTruthy();
    // The banner is brief; what to change is in the status it opens
    expect(screen.queryByText(/Your Resend key can only send/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'View details' }));
    expect(await screen.findByText(/Your Resend key can only send/)).toBeTruthy();
    // The two rate cards, and the standing they would decide
    expect(screen.getAllByText('Not reported by your email provider')).toHaveLength(3);
  });

  test('set up and healthy, it is a badge that opens the details', async () => {
    mount(() => reportOf(totals()), {
      ...auth,
      dkim: { status: 'unknown', reason: 'noSelector' },
      dmarc: { status: 'pass', record: 'v=DMARC1; p=reject;' },
    });
    await screen.findByText('Good');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('acme.io')).toBeNull();
    expect(screen.queryByText(/SES reviews an account/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Sending.*Good/ }));
    expect(await screen.findByText(/SES reviews an account/)).toBeTruthy();
    expect(await screen.findByText('v=DMARC1; p=reject;')).toBeTruthy();
    // Not found is no failure: no banner for it
    expect(screen.getByText('No key under the usual selectors')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('set up but past a limit, the button says so', async () => {
    mount(() => reportOf(totals({ complained: 40 })), {
      ...auth,
      dmarc: { status: 'pass', record: 'v=DMARC1; p=reject;' },
    });
    expect(await screen.findByRole('button', { name: /Sending.*At risk/ })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('a provider that did not answer is said in the section, not in the banner', async () => {
    mount(
      () =>
        reportOf(totals({ bouncedHard: null, complained: null }), {
          feedback: { provider: 'resend', status: 'failed', message: 'timeout' },
        }),
      { ...auth, dmarc: { status: 'pass', record: 'v=DMARC1; p=reject;' } }
    );
    expect(await screen.findByText(/Resend did not answer/)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  test('without a stats source the DNS checks still stand', async () => {
    mount(undefined);
    expect(await screen.findByText(/acme\.io DMARC: No record/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Sending.*1 to fix/ }));
    expect(await screen.findByText('acme.io')).toBeTruthy();
    expect(await screen.findByText('selector resend')).toBeTruthy();
  });
});

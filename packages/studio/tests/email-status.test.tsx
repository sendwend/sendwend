import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PageChromeProvider } from '../src/app/page-chrome';
import { peopleRoute } from '../src/app/routes/people';
import { personRoute } from '../src/app/routes/person';
import { PeopleList } from '../src/components/people-list';
import {
  type PeopleQuery,
  type Person,
  type ResolvedStudioConfig,
  emailSubscriptionStatus,
  parseEmailStatusFilter,
  readUnsubscribedFlag,
} from '../src/config';

afterEach(cleanup);

describe('the email status rule', () => {
  test('the filter takes a status, or all / nothing for everyone', () => {
    expect(parseEmailStatusFilter(undefined)).toBeUndefined();
    expect(parseEmailStatusFilter(null)).toBeUndefined();
    expect(parseEmailStatusFilter('all')).toBeUndefined();
    expect(parseEmailStatusFilter('unsubscribed')).toBe('unsubscribed');
    expect(parseEmailStatusFilter('subscribed')).toBe('subscribed');
    expect(parseEmailStatusFilter('unknown')).toBe('unknown');
  });

  test('anything else is refused, never guessed at', () => {
    for (const value of ['Subscribed', 'opted_out', '', 1, true, ['unknown'], {}]) {
      expect(() => parseEmailStatusFilter(value)).toThrow(/emailStatus must be one of/);
    }
  });

  test("the profile's unsubscribed flag reads booleans and their words only", () => {
    expect(readUnsubscribedFlag(true)).toBe(true);
    expect(readUnsubscribedFlag(false)).toBe(false);
    expect(readUnsubscribedFlag(' TRUE ')).toBe(true);
    expect(readUnsubscribedFlag('False')).toBe(false);
    for (const value of [undefined, null, 0, 1, 'yes', 'no', '', {}]) {
      expect(readUnsubscribedFlag(value)).toBeUndefined();
    }
  });

  test('an opt-out in Sendwend is unsubscribed, whatever the profile says', () => {
    for (const profileFlag of [true, false, undefined]) {
      expect(emailSubscriptionStatus({ optedOut: true, email: 'a@x.io', profileFlag })).toBe(
        'unsubscribed'
      );
    }
    expect(emailSubscriptionStatus({ optedOut: true, email: undefined, profileFlag: false })).toBe(
      'unsubscribed'
    );
  });

  test('unknown is not subscribed: a missing opt-out alone is never enough', () => {
    expect(
      emailSubscriptionStatus({ optedOut: false, email: 'a@x.io', profileFlag: undefined })
    ).toBe('unknown');
    // The profile says unsubscribed, Sendwend has no opt-out: not known to be either, and flagged
    expect(emailSubscriptionStatus({ optedOut: false, email: 'a@x.io', profileFlag: true })).toBe(
      'unknown'
    );
    // No address to be subscribed with
    expect(emailSubscriptionStatus({ optedOut: false, email: undefined, profileFlag: false })).toBe(
      'unknown'
    );
    expect(emailSubscriptionStatus({ optedOut: false, email: '', profileFlag: false })).toBe(
      'unknown'
    );
    expect(emailSubscriptionStatus({ optedOut: false, email: 'a@x.io', profileFlag: false })).toBe(
      'subscribed'
    );
    expect(
      emailSubscriptionStatus({ optedOut: false, email: 'a@x.io', profileFlag: 'false' })
    ).toBe('subscribed');
  });
});

const person = (id: string, extra: Partial<Person>): Person => ({
  id,
  email: `${id}@example.com`,
  properties: { name: id },
  journeys: { active: 0, total: 1 },
  messages: { sent: 1, opened: 0, clicked: 0, undelivered: 0 },
  optedOut: [],
  ...extra,
});

const UNSUBSCRIBED = person('Una', {
  optedOut: ['email', 'marketing'],
  emailSubscription: {
    status: 'unsubscribed',
    since: '2023-04-05T06:07:08.000Z',
    profileFlag: true,
  },
});
const SUBSCRIBED = person('Sam', {
  emailSubscription: { status: 'subscribed', profileFlag: false },
});
const UNKNOWN = person('Uli', { emailSubscription: { status: 'unknown' } });
const CONFLICT = person('Cora', { emailSubscription: { status: 'unknown', profileFlag: true } });
const LEGACY = person('Leo', { optedOut: ['marketing'] });
const EVERYONE = [UNSUBSCRIBED, SUBSCRIBED, UNKNOWN, CONFLICT, LEGACY];

const rowOf = (name: string) => {
  const row = screen.getAllByText(name)[0]?.closest('tr');
  if (!row) throw new Error(`no row for ${name}`);
  return within(row);
};

describe('the Opted out column', () => {
  test('shows each status, unknown apart from subscribed, and the other opt-outs beside it', () => {
    render(
      <PeopleList
        people={EVERYONE}
        total={EVERYONE.length}
        page={0}
        pageSize={50}
        empty="none"
        onPage={() => {}}
        onOpen={() => {}}
      />
    );
    const una = rowOf('Una');
    expect(una.getByText('Unsubscribed')).toBeTruthy();
    expect(una.getByText('marketing')).toBeTruthy();
    // The opt-out of all email is the status badge, not a second "email" badge
    expect(una.queryByText('email')).toBeNull();
    expect(una.getByText('Unsubscribed').closest('[title]')?.getAttribute('title')).toContain(
      'only transactional email still goes out'
    );

    expect(rowOf('Sam').getByText('Subscribed')).toBeTruthy();
    const uli = rowOf('Uli');
    expect(uli.getByText('Unknown')).toBeTruthy();
    expect(uli.queryByText('Subscribed')).toBeNull();
    expect(uli.getByText('Unknown').closest('[title]')?.getAttribute('title')).toContain(
      'nothing confirms they are subscribed'
    );

    const cora = rowOf('Cora');
    expect(cora.getByText('Unknown')).toBeTruthy();
    expect(cora.getByText('Profile says unsubscribed')).toBeTruthy();

    // A source without a status keeps the column as it was
    const leo = rowOf('Leo');
    expect(leo.getByText('marketing')).toBeTruthy();
    expect(leo.queryByText('Unknown')).toBeNull();
    expect(leo.queryByText('Subscribed')).toBeNull();
  });
});

/** The People and person pages under a router of their own, over a stats stub. */
function renderStudio(path: string, people: (query: PeopleQuery) => Person[]) {
  const calls: PeopleQuery[] = [];
  const config: ResolvedStudioConfig = {
    workflows: {},
    emails: {},
    pushes: {},
    discords: {},
    slacks: {},
    segments: [],
    email: {},
    stats: {
      people: (query) => {
        calls.push(query);
        const all = people(query);
        return { total: all.length, people: all.slice(query.offset, query.offset + query.limit) };
      },
      person: (id) => EVERYONE.find((candidate) => candidate.id === id) ?? null,
    },
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRouteWithContext<{
    config: ResolvedStudioConfig;
    queryClient: QueryClient;
    i18n: typeof i18next;
  }>()({
    component: () => (
      <PageChromeProvider>
        <Outlet />
      </PageChromeProvider>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      peopleRoute.update({ getParentRoute: () => root } as never),
      personRoute.update({ getParentRoute: () => root } as never),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { config, queryClient, i18n: i18next },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
  return { calls };
}

const byStatus = (query: PeopleQuery) =>
  EVERYONE.filter(
    (candidate) =>
      query.emailStatus === undefined || candidate.emailSubscription?.status === query.emailStatus
  );

describe('the People page filter', () => {
  test('offers all, unsubscribed, subscribed and unknown, and asks the source for the one picked', async () => {
    const { calls } = renderStudio('/people', byStatus);
    const trigger = await screen.findByRole('combobox', { name: 'Unsubscribe status' });
    expect(trigger.textContent).toContain('Unsubscribe status: all');
    await waitFor(() => expect(calls.at(-1)?.emailStatus).toBeUndefined());

    await act(async () => fireEvent.click(trigger));
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['Unsubscribe status: all', 'Unsubscribed', 'Subscribed', 'Unknown']);

    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Unknown' })));
    await waitFor(() => expect(calls.at(-1)?.emailStatus).toBe('unknown'));
    await waitFor(() => expect(screen.queryByText('Sam')).toBeNull());
    expect(screen.getAllByText('Uli').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Cora').length).toBeGreaterThan(0);
    expect(screen.getByTestId('email-status-hint').textContent).toContain(
      'nothing confirms they are subscribed'
    );
  });

  test('a source that ignores the filter is called out, not trusted', async () => {
    renderStudio('/people', () => [LEGACY]);
    const trigger = await screen.findByRole('combobox', { name: 'Unsubscribe status' });
    await act(async () => fireEvent.click(trigger));
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Subscribed' })));
    await waitFor(() =>
      expect(screen.getByTestId('email-status-hint').textContent).toContain(
        'does not report unsubscribe status'
      )
    );
  });
});

describe('the person page', () => {
  test('shows the email status, when the opt-out began and why', async () => {
    renderStudio('/people/Una', byStatus);
    const block = await screen.findByTestId('person-email-status');
    expect(within(block).getByText('Unsubscribed')).toBeTruthy();
    expect(block.textContent).toContain('since');
    expect(block.textContent).toContain('only transactional email still goes out');
  });

  test('an unknown status with an unsubscribed profile says the engine would still send', async () => {
    renderStudio('/people/Cora', byStatus);
    const block = await screen.findByTestId('person-email-status');
    expect(within(block).getByText('Unknown')).toBeTruthy();
    expect(within(block).getByText('Profile says unsubscribed')).toBeTruthy();
    expect(block.textContent).toContain('would still email them');
  });
});

vi.setConfig({ testTimeout: 15_000 });

describe('otherOptOuts keeps a topic named email', () => {
  test('a topic called email stays unless the channel-wide row is the one shown as status', async () => {
    const { otherOptOuts } = await import('../src/components/email-status');
    const unknown = { status: 'unknown' } as Parameters<typeof otherOptOuts>[1];
    const unsubscribed = { status: 'unsubscribed' } as Parameters<typeof otherOptOuts>[1];
    expect(otherOptOuts(['email', 'newsletter'], unknown)).toEqual(['email', 'newsletter']);
    expect(otherOptOuts(['email', 'email'], unsubscribed)).toEqual(['email']);
    expect(otherOptOuts(['email'], unsubscribed)).toEqual([]);
  });
});

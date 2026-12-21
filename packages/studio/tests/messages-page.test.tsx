import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
} from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { afterEach, describe, expect, test } from 'vitest';
import { ThemeProvider } from '../src/app/integrations/theme/root-provider';
import { PageChromeProvider } from '../src/app/page-chrome';
import { messageRoute, messagesRoute } from '../src/app/routes/messages';
import {
  type MessageDetail,
  type MessageLogEntry,
  type MessageLogQuery,
  type ResolvedStudioConfig,
  parseMessageLogChannel,
  parseMessageLogStatus,
} from '../src/config';

afterEach(cleanup);

const entry = (id: string, extra: Partial<MessageLogEntry>): MessageLogEntry => ({
  id,
  at: '2026-12-20T10:00:00.000Z',
  workflow: 'welcome',
  workflowName: 'Welcome',
  template: 'welcome_email',
  channel: 'email',
  nodeId: 'n1',
  person: 'ada',
  personName: 'Ada Lovelace',
  recipient: 'ada@example.com',
  title: 'Welcome, Ada',
  status: 'delivered',
  reason: null,
  openedAt: null,
  clickedAt: null,
  hasContent: true,
  ...extra,
});

const WELCOME = entry('0193a000-0000-7000-8000-000000000001', {});
const PING = entry('0193a000-0000-7000-8000-000000000003', {
  template: 'come_back',
  channel: 'push_ios',
  title: 'Come back',
  recipient: 'apns:abc',
  status: 'human_opened',
  openedAt: '2026-12-20T10:05:00.000Z',
});
const CODE = entry('0193a000-0000-7000-8000-000000000002', {
  template: 'sign_in_code',
  title: null,
  recipient: null,
  hasContent: false,
});

function renderStudio(path: string) {
  const calls: MessageLogQuery[] = [];
  const details: Record<string, MessageDetail> = {
    [WELCOME.id]: {
      ...WELCOME,
      deliveredAt: WELCOME.at,
      providerMessageId: 'ses-1',
      topic: 'tips',
      unsubscribedAt: null,
      content: {
        channel: 'email',
        from: 'Acme <hi@acme.test>',
        subject: 'Welcome, Ada',
        html: '<p>Hello Ada</p>',
      },
    },
    [PING.id]: {
      ...PING,
      deliveredAt: PING.at,
      providerMessageId: null,
      topic: null,
      unsubscribedAt: null,
      content: { channel: 'push', title: 'Come back', body: 'We miss you' },
    },
    [CODE.id]: {
      ...CODE,
      deliveredAt: CODE.at,
      providerMessageId: null,
      topic: null,
      unsubscribedAt: null,
      content: null,
    },
  };
  const config: ResolvedStudioConfig = {
    workflows: {},
    emails: {},
    pushes: {},
    discords: {},
    slacks: {},
    segments: [],
    email: {},
    stats: {
      messageLog: (query) => {
        calls.push(query);
        const all = [CODE, WELCOME].filter(
          (candidate) => query.search === undefined || candidate.template.includes(query.search)
        );
        return { total: all.length, messages: all.slice(query.offset, query.offset + query.limit) };
      },
      message: (id) => details[id] ?? null,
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
      messagesRoute.update({ getParentRoute: () => root } as never),
      messageRoute.update({ getParentRoute: () => root } as never),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { config, queryClient, i18n: i18next },
  });
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </ThemeProvider>
  );
  return { calls, router };
}

describe('the Messages page', () => {
  test('lists the copies, with the subject where it is kept and the template where it is not', async () => {
    renderStudio('/messages');
    expect((await screen.findAllByText('Welcome, Ada')).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Content not kept').length).toBeGreaterThan(0);
    expect(screen.getAllByText('sign_in_code').length).toBeGreaterThan(0);
    expect(screen.getByText('2 messages sent. Open one to see what it said.')).toBeTruthy();
  });

  test('asks the source for what is typed', async () => {
    const { calls } = renderStudio('/messages');
    const search = await screen.findByPlaceholderText(
      'Search by person, address, subject, push text, template or workflow'
    );
    fireEvent.change(search, { target: { value: 'sign_in' } });
    await waitFor(() => expect(calls.some((call) => call.search === 'sign_in')).toBe(true));
  });

  test('the search lives in the address and marks what it matched', async () => {
    const { calls } = renderStudio('/messages?q=welcome');
    const search = await screen.findByPlaceholderText(
      'Search by person, address, subject, push text, template or workflow'
    );
    expect((search as HTMLInputElement).value).toBe('welcome');
    await waitFor(() => expect(calls.some((call) => call.search === 'welcome')).toBe(true));
    expect((await screen.findAllByText('Welcome', { selector: 'mark' })).length).toBeGreaterThan(0);
  });

  test('a link to the plain list, like the sidebar, clears the search box', async () => {
    const { router } = renderStudio('/messages?q=welcome');
    const search = await screen.findByPlaceholderText<HTMLInputElement>(
      'Search by person, address, subject, push text, template or workflow'
    );
    expect(search.value).toBe('welcome');
    await router.navigate({ to: '/messages' } as never);
    await waitFor(() => expect(search.value).toBe(''));
    /* And it stays clear: the old text is not written back. */
    await new Promise((resolve) => {
      setTimeout(resolve, 400);
    });
    expect(search.value).toBe('');
    expect(router.state.location.search).toEqual({});
  });

  test('a copy opens on its own page with what it said', async () => {
    renderStudio(`/messages/${WELCOME.id}`);
    expect(await screen.findByText('Acme <hi@acme.test>')).toBeTruthy();
    expect(screen.getByTitle('Welcome, Ada').tagName).toBe('IFRAME');
    expect(screen.getByText('ses-1')).toBeTruthy();
  });

  test('a push opens on the lock screen it went to, as the template page draws it', async () => {
    renderStudio(`/messages/${PING.id}`);
    expect(await screen.findByRole('group', { name: 'iOS' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Android' })).toBeNull();
    expect(screen.getByText('Human opened')).toBeTruthy();
  });

  test('a copy whose content is not kept says why', async () => {
    renderStudio(`/messages/${CODE.id}`);
    expect(await screen.findByText(/its template is sensitive/)).toBeTruthy();
  });

  test('an unknown id says there is no such message', async () => {
    renderStudio('/messages/0193a000-0000-7000-8000-00000000ffff');
    expect(await screen.findByText('No such message')).toBeTruthy();
  });
});

describe('the Messages filters as they arrive', () => {
  test('take a value, or all / nothing; refuse anything else', () => {
    expect(parseMessageLogStatus('all')).toBeUndefined();
    expect(parseMessageLogStatus('skipped')).toBe('skipped');
    expect(() => parseMessageLogStatus('lost')).toThrow(/status must be one of/);
    expect(parseMessageLogChannel(undefined)).toBeUndefined();
    expect(parseMessageLogChannel('push')).toBe('push');
    expect(() => parseMessageLogChannel('sms')).toThrow(/channel must be/);
  });
});

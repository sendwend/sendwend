import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
} from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import i18next from 'i18next';
import { emailTemplate, pushTemplate } from 'sendwend';
import { afterEach, describe, expect, test } from 'vitest';
import * as z from 'zod/mini';
import { ThemeProvider } from '../src/app/integrations/theme/root-provider';
import { PageChromeProvider } from '../src/app/page-chrome';
import { emailsIndexRoute } from '../src/app/routes/emails';
import type { ResolvedStudioConfig } from '../src/config';

afterEach(cleanup);

const email = (id: string, kind: { topic: string } | { transactional: true }) =>
  emailTemplate({
    id,
    ...kind,
    from: { email: 'hello@acme.io' },
    title: id,
    props: z.strictObject({}),
    subject: id,
    preview: {},
    component: () => <p>{id}</p>,
  } as never);

const nudge = pushTemplate({
  id: 'nudge',
  topic: 'offers',
  title: 'nudge',
  props: z.strictObject({}),
  preview: {},
  content: () => ({ title: 'Come back', body: 'Your streak is waiting' }),
} as never);

/** The Templates page under a router of its own: two topic emails, a transactional one, a push. */
function renderTemplates(emails?: Record<string, unknown>) {
  const config = {
    workflows: {},
    emails: emails ?? {
      receipt: email('receipt', { transactional: true }),
      sale: email('sale', { topic: 'offers' }),
      digest: email('digest', { topic: 'tips' }),
    },
    pushes: { nudge },
    discords: {},
    slacks: {},
    segments: [],
    email: {},
    stats: {},
  } as unknown as ResolvedStudioConfig;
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
    routeTree: root.addChildren([emailsIndexRoute.update({ getParentRoute: () => root } as never)]),
    history: createMemoryHistory({ initialEntries: ['/templates'] }),
    context: { config, queryClient, i18n: i18next },
  });
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </ThemeProvider>
  );
}

const rows = () =>
  screen
    .queryAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector('.font-medium')?.textContent);

async function pick(trigger: HTMLElement, name: string) {
  await act(async () => fireEvent.click(trigger));
  await act(async () => fireEvent.click(screen.getByRole('option', { name })));
}

describe('the Templates page email kind filter', () => {
  test('shows only with the email type, and narrows to transactional, subscription or a topic', async () => {
    renderTemplates();
    const type = await screen.findByRole('combobox', { name: 'Template type' });
    await waitFor(() => expect(rows()).toEqual(['digest', 'receipt', 'sale', 'nudge']));
    expect(screen.queryByRole('combobox', { name: 'Email kind' })).toBeNull();

    await pick(type, 'Email');
    const kind = screen.getByRole('combobox', { name: 'Email kind' });
    await act(async () => fireEvent.click(kind));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All emails',
      'Transactional',
      'Subscription',
      'Topic: offers',
      'Topic: tips',
    ]);
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Transactional' })));
    expect(rows()).toEqual(['receipt']);

    await pick(kind, 'Subscription');
    expect(rows()).toEqual(['digest', 'sale']);

    await pick(kind, 'Topic: offers');
    /* The push under the same topic is not an email: the filter is the email type's. */
    expect(rows()).toEqual(['sale']);

    /* Another type hides the filter and drops its choice. */
    await pick(type, 'Push');
    expect(screen.queryByRole('combobox', { name: 'Email kind' })).toBeNull();
    expect(rows()).toEqual(['nudge']);
    await pick(type, 'Email');
    expect(rows()).toEqual(['digest', 'receipt', 'sale']);
  });

  test('labels each email row transactional or with its topic', async () => {
    renderTemplates();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(screen.getByText('Transactional')).toBeTruthy();
    expect(screen.getByText('tips')).toBeTruthy();
    /* One badge for the email under offers; the push carries none. */
    expect(screen.getAllByText('offers')).toHaveLength(1);
  });

  test('lists a topic of its own only beside another, and hides when every email is one kind', async () => {
    renderTemplates({
      receipt: email('receipt', { transactional: true }),
      sale: email('sale', { topic: 'offers' }),
    });
    await pick(await screen.findByRole('combobox', { name: 'Template type' }), 'Email');
    await act(async () => fireEvent.click(screen.getByRole('combobox', { name: 'Email kind' })));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All emails',
      'Transactional',
      'Subscription',
    ]);
    cleanup();

    renderTemplates({ sale: email('sale', { topic: 'offers' }) });
    await pick(await screen.findByRole('combobox', { name: 'Template type' }), 'Email');
    expect(screen.queryByRole('combobox', { name: 'Email kind' })).toBeNull();
  });
});

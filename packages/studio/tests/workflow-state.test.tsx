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
import { afterEach, describe, expect, test } from 'vitest';
import { PageChromeProvider } from '../src/app/page-chrome';
import { workflowsIndexRoute } from '../src/app/routes/workflows';
import { WorkflowList, workflowState } from '../src/components/workflow-list';
import type { ResolvedStudioConfig, WorkflowReport } from '../src/config';

afterEach(cleanup);

const ir = (id: string, status?: 'draft' | 'stopped' | 'archived') =>
  ({
    irVersion: 1,
    id,
    contentHash: id,
    meta: { name: id },
    ...(status !== undefined ? { status } : {}),
    trigger: { type: 'event', event: 'sign_up' },
    reentry: { mode: 'never' },
    flow: [],
  }) as unknown as Parameters<typeof workflowState>[0];

const report = (id: string, active: number): WorkflowReport => ({
  id,
  entered: 10,
  active,
  completed: 0,
  converted: 0,
});

describe('workflow state', () => {
  test('running unless stopped; stopping while journeys are still in it', () => {
    expect(workflowState(ir('a'), 3)).toBe('running');
    expect(workflowState(ir('b', 'stopped'), 3)).toBe('stopping');
    expect(workflowState(ir('c', 'stopped'), 0)).toBe('stopped');
    expect(workflowState(ir('d', 'draft'), 0)).toBe('draft');
    expect(workflowState(ir('e', 'archived'), 2)).toBe('archived');
  });

  test('each card carries its state', () => {
    render(
      <WorkflowList
        items={[
          { key: 'live', ir: ir('live') },
          { key: 'draining', ir: ir('draining', 'stopped') },
          { key: 'done', ir: ir('done', 'stopped') },
          { key: 'sketch', ir: ir('sketch', 'draft') },
        ]}
        reports={[report('live', 1), report('draining', 2), report('done', 0), report('sketch', 0)]}
        onOpen={() => {}}
      />
    );
    const card = (name: string) =>
      within(screen.getByRole('heading', { name }).closest('li') as HTMLElement);
    expect(card('live').getByText('Running')).toBeTruthy();
    expect(card('draining').getByText('Stopping')).toBeTruthy();
    expect(card('done').getByText('Stopped')).toBeTruthy();
    expect(card('sketch').getByText('Draft')).toBeTruthy();
  });
});

/** The Workflows page under a router of its own, over a reports stub. */
function renderWorkflows() {
  const workflows = {
    live: ir('live'),
    draining: ir('draining', 'stopped'),
    sketch: ir('sketch', 'draft'),
    old: ir('old', 'archived'),
  };
  const config = {
    workflows,
    emails: {},
    pushes: {},
    discords: {},
    slacks: {},
    segments: [],
    email: {},
    stats: {
      reports: () => [
        report('live', 1),
        report('draining', 2),
        report('sketch', 0),
        report('old', 0),
      ],
    },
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
    routeTree: root.addChildren([
      workflowsIndexRoute.update({ getParentRoute: () => root } as never),
    ]),
    history: createMemoryHistory({ initialEntries: ['/workflows'] }),
    context: { config, queryClient, i18n: i18next },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  );
}

const names = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent);

describe('the Workflows page status filter', () => {
  test('hides archived workflows until asked for, and narrows to the status picked', async () => {
    renderWorkflows();
    const trigger = await screen.findByRole('combobox', { name: 'Status' });
    await waitFor(() => expect(names()).toEqual(['live', 'draining', 'sketch']));
    expect(
      screen.getByText(/4 workflows defined in code\. .* 1 archived is hidden\./)
    ).toBeTruthy();

    await act(async () => fireEvent.click(trigger));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'All but archived',
      'Running',
      'Draft',
      'Stopping',
      'Stopped',
      'Archived',
    ]);
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Archived' })));
    expect(names()).toEqual(['old']);

    await act(async () => fireEvent.click(trigger));
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Stopping' })));
    expect(names()).toEqual(['draining']);

    await act(async () => fireEvent.click(trigger));
    await act(async () => fireEvent.click(screen.getByRole('option', { name: 'Stopped' })));
    expect(names()).toEqual([]);
    expect(screen.getByText('No workflows with this status')).toBeTruthy();
  });
});

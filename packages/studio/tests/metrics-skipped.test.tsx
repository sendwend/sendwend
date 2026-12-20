import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import {
  compileConfig,
  defineConfig,
  defineContract,
  performed,
  segment,
  trigger,
  workflow,
} from 'sendwend';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { looseObject, strictObject } from 'zod/mini';
import { ThemeProvider } from '../src/app/integrations/theme/root-provider';
import { routeTree } from '../src/app/routes';
import type { MessageStat, ResolvedStudioConfig, StatsSource } from '../src/config';

/* A workflow's Message Metrics table, with steps that skipped people and without. */

/* Drawn from SVG files, which jsdom cannot load; no page here is about the logo. */
vi.mock(import('../src/components/logo'), () => ({
  Brand: () => <></>,
  Logo: () => <></>,
  Mark: () => <></>,
  Wordmark: () => <></>,
}));

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal('scrollTo', () => {});
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const { events: e } = defineContract({
  events: { sign_up: looseObject({}), purchased: looseObject({}) },
  profile: strictObject({}),
});
const buyers = segment({ id: 'buyers', name: 'Buyers', condition: performed(e.purchased) });
const project = compileConfig(
  defineConfig({
    workflows: [
      workflow({
        id: 'welcome',
        name: 'Welcome',
        trigger: trigger.event(e.sign_up),
        reentry: { mode: 'never' },
      }).delay('1 day'),
    ],
    segments: [buyers],
  })
);
const CODE = {
  workflows: Object.fromEntries(project.workflows.map((ir) => [ir.id, ir])),
  segments: project.segments,
  emails: {},
  pushes: {},
  slacks: {},
  discords: {},
} as unknown as ResolvedStudioConfig;

function open(path: string, stats?: StatsSource, config = CODE) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
    context: {
      queryClient,
      i18n: i18next,
      config: stats === undefined ? config : { ...config, stats },
    },
  });
  render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>
    </ThemeProvider>
  );
  return { router, queryClient };
}

const row = (over: Partial<MessageStat> = {}): MessageStat => ({
  nodeId: '0',
  template: 'ping',
  channel: 'push_ios',
  sent: 40,
  delivered: 38,
  opened: 10,
  clicked: 2,
  unsubscribed: 0,
  ...over,
});

const source = (rows: MessageStat[]): StatsSource => ({ metrics: () => [], messages: () => rows });

describe('Message Metrics: skipped people', () => {
  test('a step that skipped people shows how many, as a share of everyone it reached', async () => {
    open(
      '/workflows/welcome',
      source([row({ skipped: { noDevice: 66, optedOut: 3, reached: 100 } })])
    );
    expect(await screen.findByRole('columnheader', { name: 'Skipped' })).toBeTruthy();
    const cell = screen.getAllByTitle('No push device: 66 · Opted out: 3');
    // The row, and the total above it
    expect(cell.map((node) => node.textContent)).toEqual(['69.0%69', '69.0%69']);
  });

  test('a source that reports no skips shows no column', async () => {
    open('/workflows/welcome', source([row()]));
    expect(await screen.findByRole('columnheader', { name: 'Sent' })).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Skipped' })).toBeNull();
  });

  test('a push that reached no device has a row of its own', async () => {
    open(
      '/workflows/welcome',
      source([
        row({
          channel: 'push',
          sent: 0,
          delivered: 0,
          opened: 0,
          clicked: 0,
          skipped: { noDevice: 5, optedOut: 0, reached: 5 },
        }),
      ])
    );
    expect(await screen.findAllByTitle('No push device: 5 · Opted out: 0')).toHaveLength(2);
  });
});

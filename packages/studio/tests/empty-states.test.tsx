import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import type { ResolvedStudioConfig, StatsSource } from '../src/config';

/* The pages as the Studio routes them, each asked the same question in its four ways of being empty. */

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
const EMPTY = { ...CODE, workflows: {}, segments: [] } as ResolvedStudioConfig;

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

const down = () => Promise.reject(new Error('db down'));
const alerts = async () => (await screen.findAllByRole('alert')).map((node) => node.textContent);

describe('no source: how to connect one, by the function the view needs', () => {
  test.each([
    ['/', 'reports'],
    ['/people', 'people'],
    ['/people/ada', 'person'],
    ['/workflows/welcome', 'metrics'],
  ])('%s starts with the database, and names %s for a source of its own', async (path, name) => {
    open(path);
    expect(await screen.findByText(/npx sendwend dev/)).toBeTruthy();
    expect(screen.getByText(name, { selector: 'code' })).toBeTruthy();
    expect(screen.queryByText(/No person with id/)).toBeNull();
  });

  test('a source without the function is told to add it: the built-in one is not used beside it', async () => {
    open('/people', { reports: () => [] });
    expect(await screen.findByText('people', { selector: 'code' })).toBeTruthy();
    expect(screen.queryByText(/--database-url/)).toBeNull();
  });

  test('lists keep their definitions and say the numbers are missing', async () => {
    open('/segments');
    expect(await screen.findByText('Sizes are not connected.')).toBeTruthy();
    expect(screen.getAllByText('Buyers')[0]).toBeTruthy();
    cleanup();
    open('/segments/buyers');
    expect(await screen.findByText('Numbers and members are not connected.')).toBeTruthy();
    expect(screen.getByText('purchased').closest('dd')?.textContent).toBe('Did purchased');
  });
});

describe('a source with nothing to say', () => {
  test('People says how people get in, with nothing to search yet', async () => {
    open('/people', { people: () => ({ people: [], total: 0 }) });
    expect(await screen.findByText('No people yet')).toBeTruthy();
    expect(screen.getByText(/journeys\.queue/)).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  test('a workflow nobody entered counts 0, and its rates are dashes that say why', async () => {
    open('/workflows', { reports: () => [] });
    expect(await screen.findAllByText('0')).toHaveLength(2);
    expect(screen.getByTitle('Nothing delivered yet').textContent).toBe('—');
    cleanup();
    open('/', { reports: () => [] });
    expect(await screen.findByText('nothing delivered yet')).toBeTruthy();
  });

  test('a rate over nothing is no rate: never 0%', async () => {
    const point = { sent: 0, delivered: 0, opened: 0, clicked: 0, entered: 0, converted: 0 };
    open('/workflows/welcome', { metrics: () => [{ date: '2026-12-01', ...point }] });
    expect(await screen.findAllByText('nothing delivered in this range')).toHaveLength(2);
    expect(screen.getByText('nobody entered in this range')).toBeTruthy();
    expect(screen.queryByText(/0\.0%/)).toBeNull();
  });
});

describe('a search that finds nothing', () => {
  test('People names the search, and clearing it brings everyone back', async () => {
    const ada = { id: 'ada', email: 'ada@example.com' };
    open('/people', {
      people: ({ search }) =>
        search === undefined ? { people: [ada], total: 1 } : { people: [], total: 0 },
    });
    expect((await screen.findAllByText('ada@example.com')).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No people match “zzz”')).toBeTruthy();
    // Not the project's own emptiness: the search stays to be changed
    expect(screen.queryByText('No people yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect((await screen.findAllByText('ada@example.com')).length).toBeGreaterThan(0);
  });

  test('a list page clears the same way', async () => {
    open('/workflows', { reports: () => [] });
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'zzz' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Clear search' }));
    expect(await screen.findByText('Welcome')).toBeTruthy();
  });
});

describe('a source that fails', () => {
  test.each([
    ['/', { reports: down }, 'Could not load the totals. db down'],
    ['/workflows', { reports: down }, 'Could not load the numbers. db down'],
    ['/segments', { segments: down }, 'Could not load the sizes. db down'],
    ['/segments/buyers', { segment: down }, 'Could not load the numbers. db down'],
    [
      '/people/ada',
      { person: () => ({ id: 'ada' }), timeline: down },
      'Could not load the timeline. db down',
    ],
  ] satisfies [string, StatsSource, string][])(
    '%s keeps the failure on the page',
    async (path, stats, message) => {
      open(path, stats);
      expect(await alerts()).toContain(message);
      expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0);
    }
  );

  test('trying again recovers in place', async () => {
    let up = false;
    open('/segments', {
      segments: () => (up ? [{ id: 'buyers', size: 42 }] : down()),
    });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getAllByText('Buyers')[0]).toBeTruthy();
    up = true;
    fireEvent.click(retry);
    expect(await screen.findAllByText('42')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('a refresh that fails keeps what was read before', () => {
  test.each(['/people', '/people/ada'])('%s', async (path) => {
    const ada = { id: 'ada', email: 'ada@example.com' };
    let up = true;
    const { queryClient } = open(path, {
      people: () => (up ? { people: [ada], total: 1 } : down()),
      person: () => (up ? ada : down()),
    });
    expect((await screen.findAllByText('ada@example.com')).length).toBeGreaterThan(0);
    up = false;
    await act(() => queryClient.refetchQueries());
    expect((await alerts()).join()).toContain('db down');
    expect(screen.getAllByText('ada@example.com').length).toBeGreaterThan(0);
  });
});

describe('a refresh that fails after an empty answer is a failure, not emptiness', () => {
  test.each([
    ['/people', 'No people yet', 'Could not load people'],
    ['/people/ada', 'No person with id ada', 'Could not load this person'],
  ])('%s', async (path, empty, failed) => {
    let up = true;
    const { queryClient } = open(path, {
      people: () => (up ? { people: [], total: 0 } : down()),
      person: () => (up ? null : down()),
    });
    expect(await screen.findByText(empty)).toBeTruthy();
    up = false;
    await act(() => queryClient.refetchQueries());
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.queryByText(empty)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('a source that reports only part', () => {
  test('what it leaves out is unknown, not explained as nothing', async () => {
    const reports = () => [{ id: 'welcome', entered: 9, active: 0, completed: 0, converted: 3 }];
    open('/workflows', { reports });
    expect(await screen.findByText('9')).toBeTruthy();
    expect(screen.queryByTitle('Nothing delivered yet')).toBeNull();
    cleanup();
    open('/', { reports });
    expect(await screen.findByText('9')).toBeTruthy();
    expect(screen.queryByText('nothing delivered yet')).toBeNull();
  });

  test('a source that answers fewer people than asked still reads on', async () => {
    const everyone = Array.from({ length: 30 }, (_, n) => ({ id: `p${n}`, email: `p${n}@x.io` }));
    open('/people', {
      people: ({ offset }) => ({ people: everyone.slice(offset, offset + 20), total: 30 }),
    });
    await screen.findAllByText('p0@x.io');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByText('Showing 1–30 of 30')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('the next page of people adds to the list, without repeating anyone', async () => {
    const everyone = Array.from({ length: 101 }, (_, n) => ({ id: `p${n}`, email: `p${n}@x.io` }));
    open('/people', {
      people: ({ offset, limit }) => ({
        people: everyone.slice(offset, offset + limit),
        total: everyone.length,
      }),
    });
    await screen.findAllByText('p0@x.io');
    expect(screen.getByText('Showing 1–50 of 101')).toBeTruthy();
    /* Someone new came in at the top: the next page starts one earlier, and p49 comes round again. */
    everyone.unshift({ id: 'new', email: 'new@x.io' });
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByText('Showing 1–99 of 102')).toBeTruthy());
    /* As often as anyone else, in the table and the phone list: never a second row. */
    const once = screen.getAllByText('p0@x.io').length;
    expect(screen.getAllByText('p49@x.io').length).toBe(once);
    expect(screen.getAllByText('p98@x.io').length).toBe(once);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByText('Showing 1–101 of 102')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test("a segment's members read on into one list, with no pager", async () => {
    const everyone = Array.from({ length: 30 }, (_, n) => ({ id: `p${n}`, email: `p${n}@x.io` }));
    const asked: Array<string | undefined> = [];
    open('/segments/buyers', {
      people: ({ offset, limit, segment: id }) => {
        asked.push(id);
        return { people: everyone.slice(offset, offset + limit), total: everyone.length };
      },
    });
    await screen.findAllByText('p0@x.io');
    expect(screen.getByText('Showing 1–25 of 30')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(screen.getByText('Showing 1–30 of 30')).toBeTruthy());
    expect(screen.getAllByText('p0@x.io').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(asked.every((id) => id === 'buyers')).toBe(true);
  });
});

describe('something that is not there', () => {
  test.each([
    ['/people/nope', { person: () => null }, 'No person with id nope', 'Back to People'],
    ['/segments/nope', undefined, 'No segment with id nope', 'Back to Segments'],
    ['/workflows/nope', undefined, 'No workflow with id nope', 'Back to Workflows'],
    ['/templates/nope', undefined, 'No template with key nope', 'Back to Templates'],
    ['/nope', undefined, 'Page not found', 'Go to Overview'],
  ] satisfies [string, StatsSource | undefined, string, string][])(
    '%s says so, with the way back',
    async (path, stats, title, back) => {
      open(path, stats);
      expect(await screen.findByText(title)).toBeTruthy();
      expect(screen.getByRole('link', { name: back })).toBeTruthy();
    }
  );

  test('an unknown segment opened from another never borrows its members', async () => {
    let answer = () => {};
    const { router } = open('/segments/buyers', {
      people: ({ segment: id }) =>
        id === 'buyers'
          ? { people: [{ id: 'ada' }], total: 1 }
          : new Promise((resolve) => {
              answer = () => resolve({ people: [], total: 0 });
            }),
    });
    expect((await screen.findAllByText('ada')).length).toBeGreaterThan(0);
    await act(() => router.navigate({ to: '/segments/$id', params: { id: 'nope' } }));
    expect(screen.queryByText('ada')).toBeNull();
    await act(async () => answer());
    expect(await screen.findByText('No segment with id nope')).toBeTruthy();
  });

  test('a segment known only by its members keeps its page', async () => {
    open('/segments/legacy', { people: () => ({ people: [{ id: 'ada' }], total: 1 }) });
    expect((await screen.findAllByText('ada')).length).toBeGreaterThan(0);
    expect(screen.queryByText('No segment with id legacy')).toBeNull();
  });

  test('a segment only the source still holds keeps its page', async () => {
    open('/segments/legacy', { segments: () => [{ id: 'legacy', size: 7 }] });
    expect(await screen.findByText('7')).toBeTruthy();
    expect(screen.queryByText('No segment with id legacy')).toBeNull();
  });
});

describe('a project with nothing in it yet', () => {
  test.each(['/', '/workflows'])('%s shows how the first workflow is written', async (path) => {
    open(path, undefined, EMPTY);
    expect(await screen.findByText('Write your first workflow')).toBeTruthy();
    expect(screen.getByText('Not connected')).toBeTruthy();
  });

  test('Segments and Templates say what they are for', async () => {
    open('/segments', undefined, EMPTY);
    expect(await screen.findByText('No segments yet')).toBeTruthy();
    cleanup();
    open('/templates', undefined, EMPTY);
    expect(await screen.findByText('No templates yet')).toBeTruthy();
  });
});

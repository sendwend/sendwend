import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Performance, duration } from '../src/app/home/performance';
import { MetricCard } from '../src/components/metric-card';
import type { PerformanceReport, PerformanceTotals } from '../src/config';
import { likeContains, uuidFloor } from '../src/postgres';

afterEach(cleanup);

const totals = (over: Partial<PerformanceTotals> = {}): PerformanceTotals => ({
  events: 0,
  eventsTotal: 0,
  messages: 0,
  undelivered: 0,
  failedRuns: 0,
  startP50: null,
  startP95: null,
  sendP50: null,
  sendP95: null,
  ...over,
});

test('durations read in the unit a person would use', () => {
  expect([4.96, 42.4, 999.6, 1_240, 59_960, 90_000].map(duration)).toEqual([
    '5 ms',
    '42 ms',
    '1.0 s',
    '1.2 s',
    '1.0 min',
    '1.5 min',
  ]);
});

test('uuidFloor is the smallest id of its millisecond', () => {
  expect(uuidFloor('2026-12-14T08:37:33.840Z')).toBe('01a273b3-3410-0000-0000-000000000000');
});

test('a search is matched as typed, its wildcards escaped', () => {
  expect(likeContains('rossi')).toBe('%rossi%');
  expect(likeContains('100%')).toBe(String.raw`%100\%%`);
  expect(likeContains(String.raw`a_b\c`)).toBe(String.raw`%a\_b\\c%`);
});

describe('MetricCard with buckets nothing was measured in', () => {
  const card = (values: (number | null)[]) =>
    render(
      <MetricCard
        label="Latency"
        value="—"
        dates={values.map((_, index) => `day ${index}`)}
        series={[{ label: 'p95', values }]}
        format={String}
      />
    );

  test('the line breaks at a gap instead of dropping to zero', () => {
    const { container } = card([5, 9, null, 7, 6]);
    const stroke = container.querySelector('path[fill="none"]')?.getAttribute('d') ?? '';
    expect(stroke.match(/M /g)).toHaveLength(2);
    expect(screen.getByText('5')).toBeDefined();
    expect(screen.queryByText('0')).toBeNull();
  });

  test('fromZero keeps the axis at zero, whatever the lowest value', () => {
    render(
      <MetricCard
        label="Events"
        value="90"
        dates={['a', 'b']}
        series={[{ label: 'Events', values: [40, 50] }]}
        format={(value) => `n${value}`}
        fromZero
      />
    );
    expect(screen.getByText('n0')).toBeDefined();
    expect(screen.queryByText('n40')).toBeNull();
  });

  test('an entirely empty series draws nothing and does not throw', () => {
    const { container } = card([null, null]);
    expect(container.querySelectorAll('path')).toHaveLength(0);
  });
});

describe('the Performance section', () => {
  const report = (over: Partial<PerformanceTotals>): PerformanceReport => ({
    totals: totals(over),
    days: [
      { date: '2026-12-13', ...totals(over) },
      { date: '2026-12-14', ...totals() },
    ],
  });
  const show = (
    source: (range: { from: string; to: string }) => PerformanceReport | Promise<PerformanceReport>
  ) =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Performance source={source} />
      </QueryClientProvider>
    );

  test('headlines come from the range totals; failures add up both kinds', async () => {
    show(() => report({ events: 1_234, undelivered: 3, failedRuns: 2, sendP95: 1_500 }));
    const headline = async (label: string) =>
      (await screen.findByRole('heading', { name: label })).closest('section')?.textContent;
    // The cards stand empty while the range loads, so wait for the numbers rather than the card
    await waitFor(async () => expect(await headline('Events received')).toContain('1,234'));
    expect(await headline('Failures')).toContain('5');
    expect(await headline('Message send latency (p95)')).toContain('1.5 s');
    expect(await headline('Run start latency (p95)')).toContain('—');
  });

  test('a longer range is asked of the source', async () => {
    const source = vi.fn<() => PerformanceReport>(() => report({ events: 1 }));
    show(source);
    await screen.findByRole('heading', { name: 'Events received' });
    const asked = source.mock.calls.length;
    fireEvent.click(screen.getByRole('tab', { name: '90 days' }));
    await waitFor(() => expect(source.mock.calls.length).toBeGreaterThan(asked));
  });

  test('the cards hold their place while the range loads', async () => {
    show(() => new Promise<PerformanceReport>(() => {}));
    expect(await screen.findByRole('heading', { name: 'Events received' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Loading…');
  });

  test('a failing source says why', async () => {
    show(() => {
      throw new Error('db down');
    });
    expect((await screen.findByRole('alert')).textContent).toContain('db down');
  });
});

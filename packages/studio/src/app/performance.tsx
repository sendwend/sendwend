import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lastDays, parseIsoDay } from '../components/date-range';
import { MetricCard, type MetricSeries, type Trend } from '../components/metric-card';
import { TabList } from '../components/tabs/tab-list';
import type { PerformanceTotals, StatsSource } from '../config';
import { StatsNotice, previousRange, statsStatus } from './routes/metrics';

const RANGES = ['7', '30', '90'] as const;
type Range = (typeof RANGES)[number];

const count = (value: number) => Math.round(value).toLocaleString();

/** Milliseconds as a person reads them: `8 ms`, `1.2 s`, `3.5 min`. */
export function duration(ms: number): string {
  if (ms < 999.5) return `${ms < 10 ? Number(ms.toFixed(1)) : Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} min`;
}

const trendOf = (delta: number): Trend => (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat');

type Read = (row: PerformanceTotals) => number | null;

const failures = (row: PerformanceTotals) => row.undelivered + row.failedRuns;

/**
 * Home's Performance section: the engine as a system rather than the journeys as marketing. What
 * it took in (events, and their running total), what it put out (messages), how fast it did both
 * (starting a run, handing a message to the transport) and what broke.
 *
 * Each headline covers the whole range and is compared with the range of the same length before.
 */
export function Performance({ source }: { source: NonNullable<StatsSource['performance']> }) {
  const { t, i18n } = useTranslation();
  const tabsId = useId();
  const [days, setDays] = useState<Range>('30');

  const range = lastDays(Number(days));
  const previous = previousRange(range);
  const query = useQuery({
    queryKey: ['performance', range.from, range.to],
    queryFn: async () => source(range),
  });
  const { data: before } = useQuery({
    queryKey: ['performance', previous.from, previous.to],
    queryFn: async () => source(previous),
  });
  const report = query.data;
  const status = statsStatus(query, report?.days.length ?? 0);

  const dates = (report?.days ?? []).map((day) =>
    parseIsoDay(day.date).toLocaleDateString(i18n.language, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    })
  );
  const line = (label: string, read: Read): MetricSeries => ({
    label,
    values: (report?.days ?? []).map(read),
  });

  const card = (
    label: string,
    read: Read,
    options: {
      series?: MetricSeries[];
      latency?: boolean;
      lowerIsBetter?: boolean;
      cumulative?: boolean;
    } = {}
  ) => {
    const format = options.latency === true ? duration : count;
    const value = report === undefined ? null : read(report.totals);
    const was = before === undefined ? null : read(before.totals);
    const delta = value === null || was === null ? undefined : value - was;
    return (
      <MetricCard
        key={label}
        label={label}
        value={value === null ? '—' : format(value)}
        {...(delta === undefined
          ? {}
          : {
              delta: {
                text: t('metrics.vsPrevious', {
                  value: `${delta > 0 ? '+' : delta < 0 ? '-' : ''}${format(Math.abs(delta))}`,
                }),
                trend: trendOf(delta),
                lowerIsBetter: options.lowerIsBetter === true,
              },
            })}
        dates={dates}
        series={options.series ?? [line(label, read)]}
        format={format}
        /* A running total starts in the millions: from zero its growth would be a flat line. */
        fromZero={options.cumulative !== true}
      />
    );
  };

  return (
    <section className="mt-10">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{t('home.performance.title')}</h2>
          <p className="mt-1 text-sm text-secondary">{t('home.performance.subtitle')}</p>
        </div>
        <TabList
          id={tabsId}
          variant="segmented"
          size="sm"
          panel={false}
          label={t('home.performance.range')}
          items={RANGES.map((value) => ({
            value,
            label: t('home.performance.days', { count: Number(value) }),
          }))}
          value={days}
          onChange={setDays}
        />
      </div>

      {status === 'ready' ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {card(t('home.performance.events'), (row) => row.events)}
          {card(t('home.performance.eventsTotal'), (row) => row.eventsTotal, { cumulative: true })}
          {card(t('home.performance.messages'), (row) => row.messages)}
          {card(t('home.performance.start'), (row) => row.startP95, {
            latency: true,
            lowerIsBetter: true,
            series: [
              line(t('home.performance.p95'), (row) => row.startP95),
              line(t('home.performance.p50'), (row) => row.startP50),
            ],
          })}
          {card(t('home.performance.send'), (row) => row.sendP95, {
            latency: true,
            lowerIsBetter: true,
            series: [
              line(t('home.performance.p95'), (row) => row.sendP95),
              line(t('home.performance.p50'), (row) => row.sendP50),
            ],
          })}
          {card(t('home.performance.failures'), failures, {
            lowerIsBetter: true,
            series: [
              line(t('home.performance.failures'), failures),
              line(t('home.performance.undelivered'), (row) => row.undelivered),
              line(t('home.performance.failedRuns'), (row) => row.failedRuns),
            ],
          })}
        </div>
      ) : (
        <StatsNotice
          status={status}
          error={query.error}
          empty={t('metrics.noData')}
          className="text-sm"
        />
      )}
    </section>
  );
}

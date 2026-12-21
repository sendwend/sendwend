import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lastDays, parseIsoDay } from '../components/date-range';
import { MetricCard, type Trend } from '../components/metric-card';
import { TabList } from '../components/tabs/tab-list';
import type { StatsRange } from '../config';
import { cn } from '../utils/cn';
import { StatsNotice, previousRange, statsStatus } from './routes/metrics';

const RANGES = ['7', '30', '90'] as const;
type Range = (typeof RANGES)[number];
/** What a `Trends` section opens on; query with it to share its first request. */
export const DEFAULT_RANGE: Range = '30';

const count = (value: number) => Math.round(value).toLocaleString();
export const percent = (value: number) => `${(value * 100).toFixed(1)}%`;

const trendOf = (delta: number): Trend => (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat');

/** Null: nothing to measure, which is not a zero. */
type Read<T> = (row: T) => number | null;

export interface TrendCard<T> {
  label: string;
  /** The headline, from the range's totals, and the line, from its days. */
  read: Read<T>;
  /** Named lines in place of the one: the headline's own first, then its parts. */
  lines?: { label: string; read: Read<T> }[];
  /** Why the headline has no value, where it can have none. */
  none?: string;
  /** How a value prints; a whole number by default. */
  format?: (value: number) => string;
  lowerIsBetter?: boolean;
  /** For a stock rather than a flow (a total so far): from zero its movement would be flat. */
  floating?: boolean;
}

/** What a source answers: the range's totals and its days. */
type Report<T> = { totals: T; days: (T & { date: string })[] };

interface Props<T, R extends Report<T>> {
  title: string;
  subtitle?: string;
  /** Identifies the source in the cache; the range is added to it. */
  queryKey: readonly string[];
  source: (range: Pick<StatsRange, 'from' | 'to'>) => MaybePromise<R>;
  cards: readonly TrendCard<T>[];
  /** The grid's columns from `xl`. */
  columns?: 3 | 4;
  /** What stands between the heading and the cards, from the range's answer; may be nothing. */
  summary?: (report: R | undefined) => ReactNode;
  /** Beside the range picker, from the range's answer: undefined while it loads or if it failed. */
  aside?: (report: R | undefined) => ReactNode;
}

type MaybePromise<T> = T | Promise<T>;

/**
 * A section of chart cards over 7, 30 or 90 days. Each headline covers the whole range and is
 * compared with the range of the same length before it.
 */
export function Trends<T extends object, R extends Report<T> = Report<T>>({
  title,
  subtitle,
  queryKey,
  source,
  cards,
  columns = 3,
  summary,
  aside,
}: Props<T, R>) {
  const { t, i18n } = useTranslation();
  const tabsId = useId();
  const [days, setDays] = useState<Range>(DEFAULT_RANGE);

  const range = lastDays(Number(days));
  const previous = previousRange(range);
  const query = useQuery({
    queryKey: [...queryKey, range.from, range.to],
    queryFn: async () => source(range),
  });
  const { data: before } = useQuery({
    queryKey: [...queryKey, previous.from, previous.to],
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

  const draw = (card: TrendCard<T>) => {
    const format = card.format ?? count;
    const value = report === undefined ? null : card.read(report.totals);
    const was = before === undefined ? null : card.read(before.totals);
    const raw = value === null || was === null ? undefined : value - was;
    /* A change too small to show in the card's format is no change: "+0.00%" in red says one. */
    const delta = raw !== undefined && format(Math.abs(raw)) === format(0) ? 0 : raw;
    return (
      <MetricCard
        key={card.label}
        label={card.label}
        value={value === null ? '—' : format(value)}
        {...(value === null && report !== undefined && card.none !== undefined
          ? { note: card.none }
          : {})}
        {...(delta === undefined
          ? {}
          : {
              delta: {
                text: t('metrics.vsPrevious', {
                  value: `${delta > 0 ? '+' : delta < 0 ? '-' : ''}${format(Math.abs(delta))}`,
                }),
                trend: trendOf(delta),
                lowerIsBetter: card.lowerIsBetter === true,
              },
            })}
        dates={dates}
        series={(card.lines ?? [card]).map(({ label, read }) => ({
          label,
          values: (report?.days ?? []).map(read),
        }))}
        format={format}
        fromZero={card.floating !== true}
      />
    );
  };

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3 md:flex-nowrap">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {subtitle !== undefined && <p className="mt-1 text-sm text-secondary">{subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 md:shrink-0 md:flex-nowrap">
          {aside?.(report)}
          <TabList
            id={tabsId}
            variant="segmented"
            size="sm"
            panel={false}
            label={t('trends.range')}
            items={RANGES.map((value) => ({
              value,
              label: t('trends.days', { count: Number(value) }),
            }))}
            value={days}
            onChange={setDays}
          />
        </div>
      </div>

      {summary !== undefined && (status === 'ready' || status === 'pending') && (
        <div className="mb-3 space-y-2 empty:hidden">{summary(report)}</div>
      )}

      {/* While the range loads, the cards stand empty (a dash, no line) in the space they will
          fill, so the page does not jump when the numbers arrive. */}
      {status === 'ready' || status === 'pending' ? (
        <div
          className={cn(
            'grid gap-3 md:grid-cols-2',
            columns === 4 ? 'xl:grid-cols-4' : 'xl:grid-cols-3'
          )}
          aria-busy={status === 'pending'}
        >
          {status === 'pending' && (
            <p role="status" className="sr-only">
              {t('metrics.loading')}
            </p>
          )}
          {cards.map(draw)}
        </div>
      ) : (
        <StatsNotice status={status} query={query} empty={t('trends.empty')} className="text-sm" />
      )}
    </section>
  );
}

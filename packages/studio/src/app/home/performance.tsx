import { useTranslation } from 'react-i18next';
import type { PerformanceTotals, StatsSource } from '../../config';
import { Trends } from '../trends';

/** Milliseconds as a person reads them: `8 ms`, `1.2 s`, `3.5 min`. */
export function duration(ms: number): string {
  if (ms < 999.5) return `${ms < 10 ? Number(ms.toFixed(1)) : Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)} s`;
  return `${(ms / 60_000).toFixed(1)} min`;
}

const failures = (row: PerformanceTotals) => row.undelivered + row.failedRuns;

/**
 * Home's Performance section: the engine as a system rather than the journeys as marketing. What
 * it took in (events, and their running total), what it put out (messages), how fast it did both
 * (starting a run, handing a message to the transport) and what broke.
 */
export function Performance({ source }: { source: NonNullable<StatsSource['performance']> }) {
  const { t } = useTranslation();
  const latency = {
    format: duration,
    lowerIsBetter: true,
    none: t('home.performance.notMeasured'),
  };
  return (
    <Trends<PerformanceTotals>
      title={t('home.performance.title')}
      subtitle={t('home.performance.subtitle')}
      queryKey={['performance']}
      source={source}
      cards={[
        { label: t('home.performance.events'), read: (row) => row.events },
        {
          label: t('home.performance.eventsTotal'),
          read: (row) => row.eventsTotal,
          floating: true,
        },
        { label: t('home.performance.messages'), read: (row) => row.messages },
        {
          ...latency,
          label: t('home.performance.start'),
          read: (row) => row.startP95,
          lines: [
            { label: t('home.performance.p95'), read: (row) => row.startP95 },
            { label: t('home.performance.p50'), read: (row) => row.startP50 },
          ],
        },
        {
          ...latency,
          label: t('home.performance.send'),
          read: (row) => row.sendP95,
          lines: [
            { label: t('home.performance.p95'), read: (row) => row.sendP95 },
            { label: t('home.performance.p50'), read: (row) => row.sendP50 },
          ],
        },
        {
          label: t('home.performance.failures'),
          read: failures,
          lowerIsBetter: true,
          lines: [
            { label: t('home.performance.failures'), read: failures },
            { label: t('home.performance.undelivered'), read: (row) => row.undelivered },
            { label: t('home.performance.failedRuns'), read: (row) => row.failedRuns },
          ],
        },
      ]}
    />
  );
}

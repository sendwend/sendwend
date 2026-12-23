import { useTranslation } from 'react-i18next';
import { type DateRange, isoDay, parseIsoDay } from '../../components/date-range';
import { MetricCard, type MetricSeries } from '../../components/metric-card';
import type { Granularity, MetricPoint } from '../../config';
import { number, percent, rate, signed, trendOf } from './format';

export const CARD_KEYS = ['sent', 'opened', 'clicked', 'converted'] as const;
type CardKey = (typeof CARD_KEYS)[number];

/**
 * Sent is a count; the other three are rates.
 *
 * Denominators follow the convention the message table uses, which is the
 * industry's: delivered against sent, everything after it against delivered.
 * Rates against `opened` (a click-to-open rate) read better in isolation but
 * stop being comparable across cards, and comparing them is the point of
 * putting the four side by side.
 */
const SERIES: Record<CardKey, (point: MetricPoint) => number | null> = {
  sent: (point) => point.sent,
  opened: (point) => rate(point.opened, point.delivered),
  clicked: (point) => rate(point.clicked, point.delivered),
  // A conversion is a user's, not a message's: entered users are its denominator
  converted: (point) => rate(point.converted, point.entered),
};

/** The card headline: one number for the whole range, the same rate a chart point uses. */
const TOTAL: Record<CardKey, (points: readonly MetricPoint[]) => number | null> = {
  sent: (points) => sum(points, 'sent'),
  opened: (points) => rate(sum(points, 'opened'), sum(points, 'delivered')),
  clicked: (points) => rate(sum(points, 'clicked'), sum(points, 'delivered')),
  converted: (points) => rate(sum(points, 'converted'), sum(points, 'entered')),
};

function sum(
  points: readonly MetricPoint[],
  key: 'sent' | 'delivered' | 'opened' | 'clicked' | 'entered' | 'converted'
) {
  return points.reduce((total, point) => total + point[key], 0);
}

/** The range just before `range`, of the same length: what the headline is compared against. */
export function previousRange(range: DateRange): DateRange {
  const from = parseIsoDay(range.from);
  const days = Math.round((parseIsoDay(range.to).getTime() - from.getTime()) / 86_400_000) + 1;
  const to = new Date(from);
  to.setDate(to.getDate() - 1);
  const start = new Date(to);
  start.setDate(start.getDate() - (days - 1));
  return { from: isoDay(start), to: isoDay(to) };
}

/** The two halves of a split metric, in the order they are plotted. */
type SplitKey = 'openedHuman' | 'openedMachine' | 'clickedHuman' | 'clickedMachine';

/**
 * Which cards decompose, and into what.
 *
 * Opens and clicks are the two the machines touch. Apple's Mail Privacy
 * Protection fetches the tracking pixel of everything it relays, Gmail's image
 * proxy caches it, and corporate scanners follow the links behind it — so both
 * numbers arrive inflated by traffic nobody caused, and an open rate that
 * doubled overnight usually means a client changed, not an audience. Sent is
 * ours to count and a conversion is a person doing something in the product,
 * so neither of those splits.
 *
 * Both halves are rated against the same denominator as their total, so the
 * three lines add up on screen exactly the way the counts do.
 */
const SPLIT: Record<CardKey, readonly [SplitKey, SplitKey] | undefined> = {
  sent: undefined,
  opened: ['openedHuman', 'openedMachine'],
  clicked: ['clickedHuman', 'clickedMachine'],
  converted: undefined,
};

/** The four chart cards: each headline over the whole range, against the range just before it. */
export function MetricCards({
  buckets,
  previousPoints,
  granularity,
}: {
  buckets: readonly MetricPoint[];
  /** The same metrics over the range before; undefined while it loads. */
  previousPoints: readonly MetricPoint[] | undefined;
  granularity: Granularity;
}) {
  const { t, i18n } = useTranslation();

  /* Formatted once for all four cards: the hover readout wants a date a person
     can read, and the card has no locale of its own. Long form, weekday and
     all — the readout is the one place there is room for it, and a weekday is
     what tells you whether a dip is the weekend. A month bucket has no weekday
     worth printing, so it names the month instead. */
  const dates = buckets.map((point) => {
    const day = parseIsoDay(point.date);
    if (granularity === 'month') {
      return day.toLocaleDateString(i18n.language, { year: 'numeric', month: 'long' });
    }
    /* A week is keyed by its Monday, so naming that Monday would read as one
       day's number when the value is seven days summed. Say which week it is. */
    if (granularity === 'week') {
      return t('metrics.range.weekOf', {
        date: day.toLocaleDateString(i18n.language, { month: 'long', day: 'numeric' }),
      });
    }
    return day.toLocaleDateString(i18n.language, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
  });

  /**
   * The lines one card plots: its total, and — where the source measured them
   * — the human and machine halves of it.
   *
   * Presence in the data is the switch, not a channel the UI hardcodes. The
   * demo source reports the split for email alone, which is where the pixel
   * prefetch problem lives, so All channels and every other filter come back
   * single-line on their own; a project that learns to tell a scanner from a
   * person on another transport gets three lines there without a UI change.
   */
  const seriesOf = (key: CardKey): MetricSeries[] => {
    const head = { label: t(`metrics.${key}`), values: buckets.map(SERIES[key]) };
    const split = SPLIT[key];
    if (split === undefined) return [head];
    /* Partial coverage is worse than none: halves that only sometimes sum to
       the whole read as a broken measurement rather than a narrower filter. */
    if (!buckets.every((point) => split.every((half) => point[half] !== undefined))) return [head];
    return [
      head,
      ...split.map((half) => ({
        label: t(`metrics.series.${half}`),
        values: buckets.map((point) => rate(point[half] ?? 0, point.delivered)),
      })),
    ];
  };

  /*
   * The headline is the whole range — a total, or one rate over all of it — and the delta
   * compares it with the range of the same length just before. The last bucket alone (today, a
   * day still in progress) made the headline small and jumpy, and 0 the moment sends paused.
   */
  const cardOf = (key: CardKey) => {
    const format = key === 'sent' ? number : percent;
    const current = TOTAL[key](buckets);
    const before = previousPoints === undefined ? undefined : TOTAL[key](previousPoints);
    const delta =
      before === undefined || before === null || current === null ? undefined : current - before;
    return (
      <MetricCard
        key={key}
        label={t(`metrics.${key}`)}
        value={buckets.length === 0 || current === null ? '—' : format(current)}
        {...(current === null
          ? { note: t(key === 'converted' ? 'metrics.nobodyEntered' : 'metrics.nothingDelivered') }
          : {})}
        delta={
          delta === undefined
            ? undefined
            : {
                text: t('metrics.vsPrevious', { value: signed(delta, format) }),
                trend: trendOf(delta),
              }
        }
        dates={dates}
        series={seriesOf(key)}
        format={format}
      />
    );
  };

  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{CARD_KEYS.map(cardOf)}</div>
  );
}

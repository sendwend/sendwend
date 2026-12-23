import type { Trend } from '../../components/metric-card';

/* How the metrics page prints its numbers and rates. */

export const number = (value: number) => value.toLocaleString();
export const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
export const signed = (value: number, format: (value: number) => string) =>
  `${value > 0 ? '+' : ''}${format(value)}`;

/** A rate with no denominator is no rate: 0% would read as a send nobody opened. */
export const rate = (part: number, whole: number) => (whole > 0 ? part / whole : null);

/** The share one funnel stage keeps of the one before it, ready to print. */
export const share = (part: number, whole: number) => {
  const value = rate(part, whole);
  return value === null ? '—' : percent(value);
};

/**
 * Sent is its own denominator, so its rate is a foregone conclusion — but it
 * is printed anyway: without it the column's count sits a line higher than
 * every other column's, and a row stops reading as a row.
 */
export const SENT_SHARE = '100%';

export function trendOf(delta: number): Trend {
  if (delta > 0) return 'up';
  if (delta < 0) return 'down';
  return 'flat';
}

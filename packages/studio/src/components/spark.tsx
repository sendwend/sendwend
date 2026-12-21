import { cn } from '../utils/cn';
import { Sparkline } from './sparkline';

/**
 * A figure's last days as a small line over a tinted area, for lists and cards. It is scaled to
 * its own range, not from zero, so a level that moves a little (a segment's size) still shows which
 * way it goes; a range under `minSpan` stays a slight slope rather than a climb. The tint has a bottom
 * edge to scan along, and is not an amount.
 *
 * No data, or nothing but zeros, is a dashed baseline: nothing happened, which a flat line at some
 * steady figure is not. The line takes --color-accent-stroke, the accent held dark enough to read
 * as a mark on a white card.
 */
export function Spark({
  values,
  minSpan = 0.1,
  className,
}: {
  values: readonly number[];
  /** The change that fills the height, as a share of the largest value; more for a noisier figure. */
  minSpan?: number;
  className?: string;
}) {
  if (values.every((value) => value === 0)) {
    return (
      <div className={cn('flex h-6 items-end', className)} aria-hidden>
        <div className="w-[69px] border-t border-dashed border-edge" />
      </div>
    );
  }
  return (
    <Sparkline
      /* A first day has nothing to slope from: level, at its figure. */
      values={values.length === 1 ? [...values, ...values] : values}
      width={69}
      height={24}
      color="var(--color-accent-stroke)"
      minSpan={minSpan}
      fill
      className={cn('block', className)}
    />
  );
}

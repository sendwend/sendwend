import { cn } from '../utils/cn';

/**
 * A row of bars, one per bucket, scaled to the largest. A zero keeps a 4% stub so the bucket
 * still reads as "measured, nothing happened"; no data at all is a dashed baseline instead, so
 * an empty series is told apart from a flat one. Bars take --color-accent-stroke, the accent held
 * dark enough to read as a mark on a white card.
 */
export function Spark({ values, className }: { values: readonly number[]; className?: string }) {
  if (values.every((value) => value === 0)) {
    return (
      <div className={cn('flex h-6 items-end', className)} aria-hidden>
        <div className="w-[69px] border-t border-dashed border-edge" />
      </div>
    );
  }
  const max = Math.max(1, ...values);
  return (
    <div className={cn('flex h-6 items-end gap-px', className)} aria-hidden>
      {values.map((value, index) => (
        <div
          // oxlint-disable-next-line react/no-array-index-key -- buckets are positional
          key={index}
          className="w-1 shrink-0 rounded-sm bg-accent-stroke/80"
          style={{ height: `${Math.max(4, (value / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

/**
 * One headline number on a card, after Sendwend's console:
 * a small label, the figure, and an optional line of context under it. `tone` colors the figure
 * when it is good or bad news on its own.
 */
export function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'good' | 'warn' | 'bad';
}) {
  return (
    <div className="min-w-0 rounded-2xl border border-transparent bg-card px-4 py-3 ring-1 ring-edge">
      <div className="text-xs text-secondary">{label}</div>
      <div
        className={cn(
          'mt-1 text-2xl font-semibold tabular-nums',
          tone === 'good' && 'text-success',
          tone === 'warn' && 'text-amber-600 dark:text-amber-400',
          tone === 'bad' && 'text-destructive'
        )}
      >
        {value}
      </div>
      {hint !== undefined && <div className="mt-0.5 text-xs text-secondary">{hint}</div>}
    </div>
  );
}

import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

/** Ported from Sendwend's console: a small tinted label. */
const BADGE = {
  gray: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
  green: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  amber: 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  red: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300',
  blue: 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  violet: 'bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  accent: 'bg-accent-badge text-accent-text',
  /** The accent turned down: a faint wash, for a column of many badges where full accent shouts. */
  accentSoft: 'bg-accent-soft text-accent-soft-text',
} as const;

export type BadgeTone = keyof typeof BADGE;

export function Badge({
  tone = 'gray',
  className,
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums',
        BADGE[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

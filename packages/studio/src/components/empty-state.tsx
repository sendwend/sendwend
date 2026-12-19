import type { ReactNode } from 'react';
import { cn } from '../utils/cn';
import { superellipse } from './corner-shape';

interface Props {
  /** A spot illustration from `illustration/spots`; left out where the page is small. */
  art?: ReactNode;
  /** Left out where the steps in `children` carry titles of their own. */
  title?: ReactNode;
  /** One or two sentences: why it is empty, and what fills it. */
  children?: ReactNode;
  /** One action, two at most: the way out of the empty state. */
  actions?: ReactNode;
  /** Takes the height of a flex column it is in, with a larger picture: a first visit, not a miss. */
  fill?: boolean;
  className?: string;
}

/**
 * A whole page or panel with nothing to show, on a card: a picture, what is empty and the way out.
 * Inside a table or a list that has a header of its own, one line of text says it instead.
 */
export function EmptyState({ art, title, children, actions, fill = false, className }: Props) {
  return (
    <div
      className={cn(
        'rounded-2xl border border-border bg-card px-6 py-10 text-center',
        fill && 'flex flex-1 flex-col items-center justify-center',
        className
      )}
      style={superellipse}
    >
      {art !== undefined && (
        <div className={cn('mx-auto mb-5 w-full', fill ? 'max-w-md' : 'max-w-72')}>{art}</div>
      )}
      {title !== undefined && <p className="text-md font-semibold">{title}</p>}
      {children !== undefined && (
        <div className="mx-auto mt-1.5 max-w-md text-sm text-balance text-secondary">
          {children}
        </div>
      )}
      {actions !== undefined && (
        <div className="mt-5 flex flex-wrap justify-center gap-2">{actions}</div>
      )}
    </div>
  );
}

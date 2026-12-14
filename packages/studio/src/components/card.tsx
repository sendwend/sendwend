import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

/** A surface, as Sendwend's console draws one. */
export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'min-w-0 rounded-2xl border border-transparent bg-card ring-1 ring-edge',
        className
      )}
    >
      {children}
    </div>
  );
}

/** A card's title row, with an optional description and an action on the right. */
export function CardHeader({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3 sm:px-5">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold">{title}</h2>
        {description !== undefined && (
          <p className="mt-0.5 text-sm text-secondary">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}

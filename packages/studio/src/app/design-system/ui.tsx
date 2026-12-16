import type { ReactNode } from 'react';
import { cn } from '../../utils/cn';

/** A group inside a drawer tab: a small heading, an optional note, then its content. */
export function Group({
  title,
  note,
  aside,
  children,
  className,
}: {
  title: string;
  note?: ReactNode;
  /** Beside the title, on the right: a control for the group. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('border-t py-6 first:border-t-0 first:pt-0', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        {aside}
      </div>
      {note && <div className="mt-1 text-xs text-secondary">{note}</div>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** A small mono label. */
export function Mono({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cn('font-mono text-xs break-all', className)}>{children}</code>;
}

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

/** Label / value rows, for facts that would not fit a table at the drawer's width. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-secondary">{label}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

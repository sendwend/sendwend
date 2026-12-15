import { Link, type LinkProps } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn';
import { BarTitle } from './page-chrome';

interface Props {
  title: string;
  /** On a page inside one of the sidebar's: that page, a quiet link back before the title. */
  parent?: { label: string; to: NonNullable<LinkProps['to']> };
  description?: ReactNode;
  /** Search, filters or view tabs, at the row's right. */
  children?: ReactNode;
}

/**
 * Every page's one title row: what this is at the left, on the content's own edge, and what you
 * can do with it at the right.
 *
 * A page the sidebar lists has a large title that scrolls away and no path, since the sidebar
 * already says where you are; its controls come beside the title from `lg`. A page inside one of
 * those (`parent`) is one 56px line that stays in view: a path at the text's own size, the way
 * back and its name. Below `md`
 * the title moves up into the shell's bar, beside the menu button, and the rest stays here.
 */
export function PageHeader({ title, parent, description, children }: Props) {
  const inner = parent !== undefined;
  const heading = (size: string) => (
    <div className="flex min-w-0 items-center gap-2">
      {parent !== undefined && (
        <>
          <Link
            to={parent.to}
            className="shrink-0 rounded-sm text-sm text-secondary transition-colors outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30"
          >
            {parent.label}
          </Link>
          <span aria-hidden className="text-sm text-muted">
            /
          </span>
        </>
      )}
      <h1
        className={cn(
          'min-w-0 truncate',
          inner ? 'text-sm font-medium' : cn('font-semibold tracking-tight', size)
        )}
      >
        {title}
      </h1>
    </div>
  );

  return (
    <>
      <BarTitle>{heading('text-md')}</BarTitle>
      <div
        className={cn(
          'flex-col gap-3 px-6',
          // With nothing but its title, it has nothing left to show once that is in the bar
          description === undefined && children === undefined ? 'hidden md:flex' : 'flex',
          inner
            ? 'pb-3 md:sticky md:top-0 md:z-20 md:h-14 md:shrink-0 md:header-fill md:flex-row md:items-center md:justify-between md:gap-6 md:pb-0'
            : 'pb-4 md:pt-6 lg:flex-row lg:items-start lg:justify-between lg:gap-6 lg:pb-6'
        )}
      >
        <div className={cn('min-w-0', description === undefined && 'hidden md:block')}>
          <div className="hidden md:block">{heading('text-2xl')}</div>
          {description !== undefined && (
            <p className="max-w-2xl text-sm text-secondary md:mt-1">{description}</p>
          )}
        </div>
        {children !== undefined && (
          <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">{children}</div>
        )}
      </div>
    </>
  );
}

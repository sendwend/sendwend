import { Link, type LinkProps } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn';
import { BarTitle } from './page-chrome';

interface Props {
  title: string;
  /** On a page inside one of the sidebar's: that page, a quiet link back before the title. */
  parent?: {
    label: string;
    to: NonNullable<LinkProps['to']>;
    /** The parent's search params to return to, such as a list's search and filters. */
    search?: Record<string, string>;
  };
  description?: ReactNode;
  /** Search and filters, on a row under the title; on an inner page its view tabs, at the right. */
  children?: ReactNode;
  /** At the title's right, on a page the sidebar lists. */
  aside?: ReactNode;
}

/**
 * Every page's top. A page the sidebar lists opens with a large title, what the page is, and its
 * search and filters on a row of their own; no path, since the sidebar already says where you are.
 *
 * A page inside one of those (`parent`) has one 56px line that stays in view: a path at the text's
 * own size, the way back and its name, and its view tabs at the right.
 *
 * Below `md` the title moves up into the shell's bar, beside the menu button.
 */
export function PageHeader({ title, parent, description, children, aside }: Props) {
  if (parent !== undefined) {
    const path = (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <Link
          to={parent.to}
          {...(parent.search === undefined ? {} : { search: parent.search as never })}
          className="shrink-0 rounded-sm text-secondary transition-colors outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30"
        >
          {parent.label}
        </Link>
        <span aria-hidden className="text-muted">
          /
        </span>
        <h1 className="min-w-0 truncate font-medium">{title}</h1>
      </div>
    );
    return (
      <>
        <BarTitle>{path}</BarTitle>
        <div
          className={cn(
            'justify-between gap-6 px-6 pb-3 md:sticky md:top-0 md:z-20 md:flex md:h-14 md:shrink-0 md:header-fill md:items-center md:pb-0',
            // Its path is in the bar on a phone: without tabs there is nothing left to show
            children === undefined && 'hidden'
          )}
        >
          <div className="hidden min-w-0 md:block">{path}</div>
          {children !== undefined && <div className="shrink-0">{children}</div>}
        </div>
      </>
    );
  }

  return (
    <>
      <BarTitle>
        <h1 className="truncate text-md font-semibold tracking-tight">{title}</h1>
      </BarTitle>
      <div className={cn('px-6 pb-4 md:pt-6', description === undefined && 'hidden md:block')}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="hidden text-2xl font-semibold tracking-tight md:block">{title}</h1>
            {description !== undefined && (
              <p className="max-w-2xl text-sm text-secondary md:mt-1">{description}</p>
            )}
          </div>
          {aside}
        </div>
        {children !== undefined && (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">{children}</div>
        )}
      </div>
    </>
  );
}

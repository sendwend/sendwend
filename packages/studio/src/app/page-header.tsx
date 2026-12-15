import { Link, type LinkProps } from '@tanstack/react-router';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { type ReactNode, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../utils/cn';
import { BarTitle, SidebarContext } from './page-chrome';

/**
 * Collapses and expands the sidebar, from where the phone's bar has its menu button: one corner
 * for getting at the navigation, at any width. Its icon stands on the content's left edge.
 */
function SidebarToggle() {
  const { t } = useTranslation();
  const sidebar = useContext(SidebarContext);
  if (sidebar === undefined) return null;
  const Icon = sidebar.collapsed ? PanelLeftOpen : PanelLeftClose;
  const label = t(sidebar.collapsed ? 'nav.expand' : 'nav.collapse');
  return (
    <button
      type="button"
      onClick={sidebar.toggle}
      aria-expanded={!sidebar.collapsed}
      aria-label={label}
      title={label}
      className="-ml-2 hidden size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors outline-none hover:bg-selected hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 md:flex dark:focus-visible:ring-white/30"
    >
      <Icon aria-hidden className="size-4" strokeWidth={2} />
    </button>
  );
}

interface Props {
  title: string;
  /** On a page inside one of the sidebar's: that page, a quiet link back before the title. */
  parent?: { label: string; to: NonNullable<LinkProps['to']> };
  description?: ReactNode;
  /** Search and filters, on a row under the title; on an inner page its view tabs, at the right. */
  children?: ReactNode;
}

/**
 * Every page's top. A page the sidebar lists has the sidebar's button on a line of its own, then a
 * large title, what the page is, and its search and filters on a row of their own, all on the
 * content's left edge; no path, since the sidebar already says where you are. (On the title's
 * line the button was a small icon against large type, and the two never sat right.)
 *
 * A page inside one of those (`parent`) is that first line alone, and it stays in view: the
 * button, a path at the text's own size, and its view tabs at the right. The button so keeps one
 * place on every page, level with the sidebar's logo.
 *
 * Below `md` the title moves up into the shell's bar, beside the menu button.
 */
export function PageHeader({ title, parent, description, children }: Props) {
  if (parent !== undefined) {
    const path = (
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <Link
          to={parent.to}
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
          <div className="hidden min-w-0 items-center gap-2 md:flex">
            <SidebarToggle />
            {path}
          </div>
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
      <div className={cn('px-6 pb-4', description === undefined && 'hidden md:block')}>
        <div className="hidden h-14 items-center md:flex">
          <SidebarToggle />
        </div>
        <h1 className="hidden text-2xl font-semibold tracking-tight md:block">{title}</h1>
        {description !== undefined && (
          <p className="max-w-2xl text-sm text-secondary md:mt-1">{description}</p>
        )}
        {children !== undefined && (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">{children}</div>
        )}
      </div>
    </>
  );
}

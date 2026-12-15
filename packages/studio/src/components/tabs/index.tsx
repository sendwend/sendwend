import { Link, type LinkProps } from '@tanstack/react-router';
import { cn } from '../../utils/cn';

/**
 * Segmented view switcher for detail-page headers, drawn as the design system's
 * segmented tabs (tab-list.tsx): a gray track, the current tab raised as a card.
 * Router-aware: items are Links, so active state follows the URL and deep links
 * just work.
 */
export interface TabItem {
  to: string;
  label: string;
  /** Match the route exactly (for index tabs whose path prefixes the others). */
  exact?: boolean;
}

interface Props {
  items: readonly TabItem[];
  /** Route params shared by every tab link, e.g. `{ name }`. */
  params?: Record<string, string>;
  className?: string;
}

export function Tabs({ items, params, className }: Props) {
  return (
    <nav className={cn('inline-flex gap-0.5 rounded-lg bg-selected p-0.5', className)}>
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to as LinkProps['to']}
          params={params as LinkProps['params']}
          activeOptions={{ exact: item.exact ?? false }}
          className={cn(
            'inline-flex h-8 items-center justify-center rounded-md border border-transparent px-3',
            'text-sm font-medium whitespace-nowrap text-secondary transition-colors hover:text-primary',
            'outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30'
          )}
          activeProps={{ className: '!bg-card !text-primary shadow-xs ring-1 ring-edge' }}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

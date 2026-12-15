import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/**
 * Collapses and expands the sidebar, from its edge: half on either side of the line, level with
 * the logo. It belongs to neither the rail nor the page, so it takes no room in a title row and is
 * in the same place, in sight, in both states. Drawn at 24px, 36px to the pointer.
 *
 * Its outline is solid in dark mode, where a Button's is translucent: half of it lies on the gray
 * rail and half on the black page, and one see-through color came out as two.
 *
 * Place it right after the rail; the rail clips what overflows it, so this cannot sit inside.
 * z-30: above a page's sticky title row (z-20).
 */
export function SidebarToggle({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const Icon = collapsed ? ChevronRight : ChevronLeft;
  const label = t(collapsed ? 'nav.expand' : 'nav.collapse');
  return (
    <div className="relative z-30 hidden w-0 md:block">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-label={label}
        title={label}
        className="absolute top-4 -left-3 flex size-6 items-center justify-center rounded-md border border-transparent bg-card text-secondary shadow-xs ring-1 ring-edge transition-colors outline-none before:absolute before:-inset-1.5 hover:text-primary hover:ring-edge-strong focus-visible:ring-3 focus-visible:ring-black/20 dark:shadow-none dark:ring-gray-600 dark:hover:ring-gray-500 dark:focus-visible:ring-white/30"
      >
        <Icon aria-hidden className="size-3.5" strokeWidth={2} />
      </button>
    </div>
  );
}

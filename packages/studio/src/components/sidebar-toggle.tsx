import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/**
 * Collapses and expands the sidebar, from its edge: half on either side of the line, level with
 * the logo. It belongs to neither the rail nor the page, so it takes no room in a title row and is
 * in the same place, in sight, in both states. Drawn at 24px, 36px to the pointer.
 *
 * Its outline is the rail's own solid line, not a Button's translucent ring and shadow: half of it
 * lies on the rail and half on the page, and over two backgrounds those came out as two colors.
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
        className="absolute top-4 -left-3 flex size-6 items-center justify-center rounded-md border border-border bg-card text-secondary shadow-xs transition-colors outline-none before:absolute before:-inset-1.5 hover:border-canvas-edge hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 dark:shadow-none dark:focus-visible:ring-white/30"
      >
        <Icon aria-hidden className="size-3.5" strokeWidth={2} />
      </button>
    </div>
  );
}

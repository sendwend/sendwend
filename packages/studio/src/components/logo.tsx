import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { CSSProperties } from 'react';
import IconSvg from '../app/assets/brand/icon.svg?react';
import LogoSvg from '../app/assets/brand/logo.svg?react';
import WordmarkSvg from '../app/assets/brand/wordmark.svg?react';
import { cn } from '../utils/cn';

/*
 * The Sendwend logo in its three versions, the SVG files Sendwend serves under
 * public/brand (copied to app/assets/brand): `logo.svg` the mark and the name (144 × 28),
 * `icon.svg` the mark on the 24 × 24 app icon, `wordmark.svg` the name alone (112 × 18). Their
 * shapes fill with `currentColor`, so they follow the text color and turn over between light and
 * dark on their own.
 */

interface Props {
  className?: string;
  style?: CSSProperties;
}

/** The mark and the name: `logo.svg`. */
export function Logo({ className, style }: Props) {
  return <LogoSvg aria-hidden className={cn('shrink-0', className)} style={style} />;
}

/** The mark alone, in the app icon's box with its margin: `icon.svg`. */
export function Mark({ className, style }: Props) {
  return <IconSvg aria-hidden className={cn('shrink-0', className)} style={style} />;
}

/** The name alone: `wordmark.svg`. */
export function Wordmark({ className, style }: Props) {
  return <WordmarkSvg aria-hidden className={cn('shrink-0', className)} style={style} />;
}

/** The logo's height in the rail, as Sendwend's header draws it (`md`). */
const LOGO_HEIGHT = 24;

/**
 * The rail's brand block: `logo.svg`, then "Studio" on the name's baseline; the block is centred
 * on the header line. Collapsed, the same file is cropped to its mark (a narrower viewBox), so the
 * mark keeps its size and its x in both states and collapsing the rail animates as pure width.
 *
 * With `toggle` it also collapses and expands the rail: a button at the block's right; collapsed,
 * where there is no room for one, the mark is the button and shows its icon on hover and focus.
 */
export function Brand({
  collapsed = false,
  toggle,
}: {
  collapsed?: boolean;
  toggle?: { label: string; onClick: () => void };
}) {
  const mark = (className: string) => (
    <LogoSvg
      aria-hidden
      viewBox="0 0 26 28"
      className={cn('shrink-0', className)}
      style={{ height: LOGO_HEIGHT, width: (LOGO_HEIGHT * 26) / 28 }}
    />
  );
  const focus =
    'outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30';
  if (collapsed && toggle !== undefined) {
    return (
      <div className="flex h-14 shrink-0 items-center px-3">
        <button
          type="button"
          onClick={toggle.onClick}
          aria-label={toggle.label}
          title={toggle.label}
          className={cn(
            'group flex h-9 w-full items-center rounded-lg px-2.5 hover:bg-selected',
            focus
          )}
        >
          {mark('group-hover:hidden group-focus-visible:hidden')}
          <PanelLeftOpen
            aria-hidden
            strokeWidth={2}
            className="mx-[3px] hidden size-4 shrink-0 text-secondary group-hover:block group-focus-visible:block"
          />
        </button>
      </div>
    );
  }
  return (
    <div className="flex h-14 shrink-0 items-center pr-3 pl-5.5" aria-label="sendwend Studio">
      {collapsed ? (
        mark('')
      ) : (
        <span className="flex items-end gap-1.5 whitespace-nowrap">
          <Logo style={{ height: LOGO_HEIGHT, width: (LOGO_HEIGHT * 144) / 28 }} />
          {/* Bottom-aligned, a 14px / 20px line's baseline sits 4.9px above its box's bottom,
              where the name's baseline sits in the 24px logo (4.7px): the two share a line. */}
          <span className="text-sm font-medium text-secondary">Studio</span>
        </span>
      )}
      {toggle !== undefined && (
        <button
          type="button"
          onClick={toggle.onClick}
          aria-label={toggle.label}
          title={toggle.label}
          className={cn(
            'ml-auto flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-selected hover:text-primary',
            focus
          )}
        >
          <PanelLeftClose aria-hidden className="size-4" strokeWidth={2} />
        </button>
      )}
    </div>
  );
}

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
 */
export function Brand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className="flex h-14 shrink-0 items-center px-5.5" aria-label="sendwend Studio">
      {collapsed ? (
        <LogoSvg
          aria-hidden
          viewBox="0 0 26 28"
          className="shrink-0"
          style={{ height: LOGO_HEIGHT, width: (LOGO_HEIGHT * 26) / 28 }}
        />
      ) : (
        <span className="flex items-end gap-1.5 whitespace-nowrap">
          <Logo style={{ height: LOGO_HEIGHT, width: (LOGO_HEIGHT * 144) / 28 }} />
          {/* Bottom-aligned, a 14px / 20px line's baseline sits 4.9px above its box's bottom,
              where the name's baseline sits in the 24px logo (4.7px): the two share a line. */}
          <span className="text-sm font-medium text-secondary">Studio</span>
        </span>
      )}
    </div>
  );
}

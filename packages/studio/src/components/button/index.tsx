import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../utils/cn';

export type Size = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

interface Props extends Omit<ComponentProps<'button'>, 'type'> {
  size?: Size;
  children?: ReactNode;
  type?: 'submit' | 'reset' | 'button';
  variant?: 'text' | 'accent' | 'soft' | 'default' | 'destructive' | 'outline' | 'secondary';
}

const SIZE_STYLE: Record<Size, string> = {
  xs: 'h-7 px-3 text-xs rounded-md focus-visible:ring-3',
  sm: 'h-9 px-3 text-sm rounded-lg focus-visible:ring-3',
  md: 'h-10 px-4 text-sm rounded-xl focus-visible:ring-3',
  lg: 'h-12 px-6 text-md rounded-xl focus-visible:ring-3',
  xl: 'h-14 px-8 text-lg rounded-2xl focus-visible:ring-3',
};

/**
 * Ported from Sendwend's design system, the same API
 * plus `secondary`, kept as an alias of `outline` for code written against the studio's earlier
 * Button.
 *
 * The raised variants (default, accent, destructive, outline) share one construction: a 1px ring
 * outside a transparent border and a two-layer shadow below. outline's ring and shadow are gray
 * (shadow-xs); a solid variant's ring is a darker shade of its fill, and its shadow is tinted
 * with that shade at 30% (1px down, 2px blur) and 15% (2px down, 4px blur), which a gray one under
 * the opaque ring would not show. Pressing a solid variant darkens the fill.
 */
const RAISED = 'border border-transparent shadow-xs ring-1';

const VARIANT_STYLE = {
  text: cn(
    'border-none bg-transparent text-primary',
    'hover:bg-gray-100 focus-visible:ring-black/10 active:bg-gray-200/80',
    'dark:hover:bg-gray-800 dark:focus-visible:ring-white/20 dark:active:bg-gray-700/80'
  ),
  accent: cn(
    RAISED,
    'bg-accent text-on-accent ring-accent-dark active:bg-accent-dark',
    'shadow-[0_1px_2px_color-mix(in_oklab,var(--color-accent-dark)_30%,transparent),0_2px_4px_color-mix(in_oklab,var(--color-accent-dark)_15%,transparent)]',
    'focus-visible:ring-accent-badge'
  ),
  // Flat, like the docs nav's current page: the accent tint (--color-accent-badge) under the
  // readable accent text. The tint's opacity is tuned per accent to keep the text readable, so
  // hover and press add an inset line in the text's color instead of deepening it.
  soft: cn(
    'border border-transparent bg-accent-badge text-accent-text',
    'hover:inset-ring hover:inset-ring-accent-text/25 active:inset-ring-accent-text/45',
    'focus-visible:ring-accent-badge'
  ),
  default: cn(
    RAISED,
    'bg-gray-900 text-white ring-gray-950 focus-visible:ring-black/20 active:bg-gray-800',
    'shadow-[0_1px_2px_rgb(0_0_0/0.3),0_2px_4px_rgb(0_0_0/0.15)]',
    'dark:bg-white dark:text-black dark:ring-gray-300 dark:focus-visible:ring-white/30 dark:active:bg-gray-200'
  ),
  destructive: cn(
    RAISED,
    // The fill tokens (styles.css) hold white text at AA in both themes.
    'bg-destructive-fill text-white ring-destructive-fill-pressed focus-visible:ring-destructive-fill/40 active:bg-destructive-fill-pressed',
    'shadow-[0_1px_2px_color-mix(in_oklab,var(--color-destructive-fill-pressed)_30%,transparent),0_2px_4px_color-mix(in_oklab,var(--color-destructive-fill-pressed)_15%,transparent)]'
  ),
  outline: cn(
    RAISED,
    'text-primary ring-edge',
    'bg-white focus-visible:ring-black/10 active:bg-gray-100/70',
    'dark:bg-gray-900 dark:focus-visible:ring-white/30 dark:active:bg-gray-800'
  ),
};

/** With `secondary`, the studio's earlier name, drawn as `outline`. */
const VARIANTS = { ...VARIANT_STYLE, secondary: VARIANT_STYLE.outline };

/** A button's look, for a link that acts as one. */
export const buttonClass = (variant: keyof typeof VARIANTS, size: Size) =>
  cn(
    SIZE_STYLE[size],
    VARIANTS[variant],
    'inline-flex items-center justify-center',
    'text-center font-medium transition-all duration-100 focus:outline-none',
    'disabled:pointer-events-none disabled:opacity-50'
  );

export function Button({
  children,
  className,
  size = 'md',
  type = 'button',
  variant = 'default',
  ...props
}: Props) {
  return (
    <button
      // oxlint-disable-next-line react/button-has-type
      type={type}
      className={cn(buttonClass(variant, size), className)}
      {...props}
    >
      {children}
    </button>
  );
}

import { type CSSProperties, type ReactNode, createContext, use, useEffect } from 'react';
import { cn } from '../../utils/cn';
import { useTheme } from '../integrations/theme/root-provider';
import { MeasureKey } from './measure';

/**
 * - `light`, `dark`: the page in one theme.
 * - `both`: the component twice, light above dark, each at the full width, so its breakpoints
 *   answer to the viewport exactly as on the real page.
 */
export type Mode = 'both' | 'light' | 'dark';

export interface Accent {
  light: string;
  dark: string;
}

export type DrawerTab = 'color' | 'type' | 'spacing' | 'motion' | 'icons' | 'grid';

/** What the drawer sets, kept in the layout route so it survives navigation. */
export interface DesignSystemState {
  mode: Mode;
  accent: Accent | null;
  grid: boolean;
  open: boolean;
  tab: DrawerTab;
  setMode: (mode: Mode) => void;
  setAccent: (accent: Accent | null) => void;
  setGrid: (grid: boolean) => void;
  setOpen: (open: boolean) => void;
  setTab: (tab: DrawerTab) => void;
}

export const DesignSystemContext = createContext<DesignSystemState | null>(null);

export function useDesignSystem() {
  const state = use(DesignSystemContext);
  if (!state) throw new Error('useDesignSystem must be used under the design-system layout');
  return state;
}

/**
 * Accents to try: Tailwind's hues in palette order, each at the shade Catalyst's Button fills
 * with (catalyst.tailwindui.com/docs/button), the same in both themes as Catalyst has it. The
 * light hues sit at 300 or 400 and take dark text (--color-on-accent), the rest at 500 or 600
 * take white. No override is the studio's own accent, which the drawer's Reset returns to.
 */
export const PRESETS: { name: string; shade: string; accent: Accent }[] = [
  { name: 'Red', shade: '600', accent: { light: '#dc2626', dark: '#dc2626' } },
  { name: 'Orange', shade: '500', accent: { light: '#f97316', dark: '#f97316' } },
  { name: 'Amber', shade: '400', accent: { light: '#fbbf24', dark: '#fbbf24' } },
  { name: 'Yellow', shade: '300', accent: { light: '#fde047', dark: '#fde047' } },
  { name: 'Lime', shade: '300', accent: { light: '#bef264', dark: '#bef264' } },
  { name: 'Green', shade: '600', accent: { light: '#16a34a', dark: '#16a34a' } },
  { name: 'Emerald', shade: '600', accent: { light: '#059669', dark: '#059669' } },
  { name: 'Teal', shade: '600', accent: { light: '#0d9488', dark: '#0d9488' } },
  { name: 'Cyan', shade: '300', accent: { light: '#67e8f9', dark: '#67e8f9' } },
  { name: 'Sky', shade: '500', accent: { light: '#0ea5e9', dark: '#0ea5e9' } },
  { name: 'Blue', shade: '600', accent: { light: '#2563eb', dark: '#2563eb' } },
  { name: 'Indigo', shade: '500', accent: { light: '#6366f1', dark: '#6366f1' } },
  { name: 'Violet', shade: '500', accent: { light: '#8b5cf6', dark: '#8b5cf6' } },
  { name: 'Purple', shade: '500', accent: { light: '#a855f7', dark: '#a855f7' } },
  { name: 'Fuchsia', shade: '500', accent: { light: '#d946ef', dark: '#d946ef' } },
  { name: 'Pink', shade: '500', accent: { light: '#ec4899', dark: '#ec4899' } },
  { name: 'Rose', shade: '500', accent: { light: '#f43f5e', dark: '#f43f5e' } },
];

/**
 * The studio's accent (index.css: lime-300 in both themes, as Sendwend) as hex, for the
 * color inputs before anything is picked.
 */
export const CURRENT: Accent = { light: '#bef264', dark: '#bef264' };

/**
 * The accent and everything index.css derives from it, declared on an element: the derived
 * tokens are computed where they are declared, so overriding --color-accent alone would leave
 * them on the old color.
 */
export function accentStyle(color: string, dark: boolean): CSSProperties {
  return {
    '--color-accent': color,
    '--color-accent-badge': `oklch(from ${color} l c h / ${dark ? 'clamp(0.2, 1 - l, 0.45)' : 'clamp(0.15, 0.16 / (1 - pow(l, 3)), 0.6)'})`,
    '--color-accent-dark': `oklch(from ${color} calc(l - 0.1) c h)`,
    '--color-on-accent': `oklch(from ${color} clamp(0.25, (0.71 - l) * 1000, 1) calc(c * clamp(0, (l - 0.71) * 1000, 0.35)) h)`,
    '--color-accent-text': `oklch(from ${color} ${dark ? 'max(l, 0.8)' : 'min(l, 0.45)'} c h)`,
    '--color-accent-stroke': dark ? color : `oklch(from ${color} min(l, 0.7) c h)`,
    '--color-link': 'var(--color-accent-text)',
    '--color-accent-hover': `oklch(from ${color} l c h / 0.1)`,
    '--color-accent-ring': `oklch(from ${color} l c h / 0.25)`,
    '--default-ring-color': color,
  } as CSSProperties;
}

/**
 * One theme, with the accent override: everything under it renders as the page would in that
 * theme (the `dark:` variant matches any `.dark` ancestor). Measured colors under it are taken
 * again when the accent changes.
 */
/**
 * Whether the copy being rendered is the dark one, for what cannot follow the `.dark` class: a
 * widget in an iframe (Turnstile) takes its theme as a prop when it loads.
 */
export const CopyDark = createContext(false);

export function Theme({
  dark,
  className,
  children,
}: {
  dark: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { accent } = useDesignSystem();
  const color = accent && (dark ? accent.dark : accent.light);
  return (
    <MeasureKey value={color ?? 'default'}>
      <div
        className={cn('bg-page text-primary', dark && 'dark', className)}
        style={color ? accentStyle(color, dark) : undefined}
      >
        <CopyDark value={dark}>{children}</CopyDark>
      </div>
    </MeasureKey>
  );
}

/**
 * The root stays light, so a light theme is light: a dark one carries the class itself. Leaving
 * the design system restores the studio's theme.
 */
export function useLightRoot() {
  const { resolved } = useTheme();
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      if (root.classList.contains('dark')) root.classList.remove('dark');
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => {
      observer.disconnect();
      root.classList.toggle('dark', resolved === 'dark');
    };
  }, [resolved]);
}

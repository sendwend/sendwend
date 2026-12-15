import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { cn } from '../../utils/cn';

export interface TabListItem<T extends string> {
  value: T;
  label: string;
  /** Before the label, sized by the caller (16px at `sm`, 18px at `md`). */
  icon?: ReactNode;
  disabled?: boolean;
}

type Variant = 'underline' | 'segmented' | 'pill';
type Size = 'sm' | 'md';

interface Props<T extends string> {
  /**
   * Ties the tabs to their `TabPanel` (pass the same id to both, from `useId()`): each tab is
   * `${id}-tab-${value}` and controls `${id}-panel`.
   */
  id: string;
  items: readonly TabListItem<T>[];
  value: T;
  /**
   * - `underline`: a page's sections, a line under the row and a bar under the current tab;
   * - `segmented`: a few views of one thing in a gray track, the current tab raised as a card;
   * - `pill`: a quieter row inside a panel (a drawer, a toolbar), the current tab tinted.
   */
  variant?: Variant;
  size?: Size;
  /** Stretches the tabs to share the row (segmented and pill). */
  fill?: boolean;
  /** Accessible name of the row, when no visible heading names it. */
  label?: string;
  /**
   * `false` when the row switches a whole view (a page's theme, what a section shows) rather than
   * a `TabPanel`, so the tabs point at no panel.
   */
  panel?: boolean;
  className?: string;
  onChange: (value: T) => void;
}

const SIZE: Record<Variant, Record<Size, string>> = {
  underline: { sm: 'h-9 text-sm', md: 'h-11 text-md' },
  segmented: { sm: 'h-7 px-2.5 text-xs', md: 'h-8 px-3 text-sm' },
  pill: { sm: 'h-7 px-2.5 text-sm', md: 'h-9 px-3 text-sm' },
};

const ROW: Record<Variant, string> = {
  underline: 'flex gap-6 border-b',
  // `selected`, not `hover`: the studio's hover is a step lighter than Sendwend's (index.css).
  segmented: 'inline-flex gap-0.5 rounded-lg bg-selected p-0.5',
  pill: 'inline-flex gap-1',
};

const TAB: Record<Variant, { base: string; selected: string; idle: string }> = {
  underline: {
    base: 'relative -mb-px rounded-t-md after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full',
    selected: 'after:bg-primary',
    idle: 'text-secondary hover:text-primary hover:after:bg-edge-strong',
  },
  segmented: {
    base: 'rounded-md border border-transparent',
    selected: 'bg-card shadow-xs ring-1 ring-edge',
    idle: 'text-secondary hover:text-primary',
  },
  pill: {
    base: 'rounded-lg',
    selected: 'bg-selected',
    idle: 'text-secondary hover:bg-selected hover:text-primary',
  },
};

/**
 * A row of tabs over one panel, with the WAI-ARIA tabs pattern: one tab in the Tab order, arrow
 * keys (and Home / End) move between tabs and select as they go, disabled tabs are skipped. Every
 * label is medium weight in every state, so selecting one does not shift the row.
 */
export function TabList<T extends string>({
  id,
  items,
  value,
  variant = 'underline',
  size = 'md',
  fill = false,
  label,
  panel = true,
  className,
  onChange,
}: Props<T>) {
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const move = (event: KeyboardEvent) => {
    const enabled = items.flatMap((item, index) => (item.disabled ? [] : [index]));
    const at = enabled.indexOf(items.findIndex((item) => item.value === value));
    const next = {
      ArrowRight: enabled[(at + 1) % enabled.length],
      ArrowLeft: enabled[(at - 1 + enabled.length) % enabled.length],
      Home: enabled[0],
      End: enabled.at(-1),
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const item = items[next];
    if (!item) return;
    onChange(item.value);
    tabs.current[next]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={move}
      className={cn(
        ROW[variant],
        fill && variant !== 'underline' && 'flex w-full',
        'overflow-x-auto',
        className
      )}
    >
      {items.map((item, index) => {
        const selected = item.value === value;
        return (
          <button
            key={item.value}
            ref={(element) => {
              tabs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${item.value}`}
            aria-selected={selected}
            aria-controls={panel ? `${id}-panel` : undefined}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            onClick={() => onChange(item.value)}
            className={cn(
              'inline-flex shrink-0 items-center justify-center gap-1.5 font-medium whitespace-nowrap transition-colors',
              'outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30',
              'disabled:cursor-not-allowed disabled:opacity-50',
              SIZE[variant][size],
              TAB[variant].base,
              selected ? TAB[variant].selected : TAB[variant].idle,
              fill && variant !== 'underline' && 'flex-1'
            )}
          >
            {item.icon}
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

interface PanelProps<T extends string> {
  /** The id given to `Tabs`. */
  id: string;
  /** The selected tab, which names the panel. */
  value: T;
  className?: string;
  children: ReactNode;
}

/** The content under `Tabs`, named by the selected tab. */
export function TabPanel<T extends string>({ id, value, className, children }: PanelProps<T>) {
  return (
    <div
      role="tabpanel"
      id={`${id}-panel`}
      aria-labelledby={`${id}-tab-${value}`}
      // Focusable, so Tab from the row reaches a panel with nothing focusable in it.
      tabIndex={0}
      className={cn('outline-none focus-visible:ring-3 focus-visible:ring-black/20', className)}
    >
      {children}
    </div>
  );
}

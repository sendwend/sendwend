import type { LucideIcon } from 'lucide-react';
import { cn } from '../utils/cn';

const SIZES = {
  /** In a 36px row: the sidebar's theme. */
  sm: { track: 'rounded-lg', button: 'size-7 rounded-md', icon: 16 },
  /** As tall as an `md` field, to stand beside one. */
  md: { track: 'h-[42px] rounded-xl', button: 'h-full w-10 rounded-[10px]', icon: 18 },
} as const;

/**
 * A few choices as icons in a gray track, the current one raised as a card: one click each, and
 * no room spent on words. Every icon has to say what it is by itself; the label is its tooltip.
 */
export function IconSwitch<T extends string>({
  label,
  options,
  value,
  size = 'sm',
  className,
  onChange,
}: {
  /** Accessible name of the group. */
  label: string;
  options: readonly { value: T; label: string; icon: LucideIcon }[];
  value: T;
  size?: keyof typeof SIZES;
  className?: string;
  onChange: (value: T) => void;
}) {
  const style = SIZES[size];
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('flex shrink-0 gap-0.5 bg-selected p-0.5', style.track, className)}
    >
      {options.map(({ value: option, label: name, icon: Icon }) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          aria-label={name}
          title={name}
          onClick={() => onChange(option)}
          className={cn(
            'flex items-center justify-center border border-transparent transition-colors',
            'outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30',
            style.button,
            option === value
              ? 'bg-card text-primary shadow-xs ring-1 ring-edge'
              : 'text-secondary hover:text-primary'
          )}
        >
          <Icon size={style.icon} strokeWidth={2} aria-hidden />
        </button>
      ))}
    </div>
  );
}

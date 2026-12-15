import { useMergeRefs } from '@floating-ui/react';
import { ChevronsUpDownIcon } from 'lucide-react';
import type { Ref } from 'react';
import { cn } from '../../utils/cn';
import type { Size } from '../input';

export type { Size } from '../input';
import { type Option, useSelectMenu } from './menu';

interface Props {
  /** The trigger's height, padding, text and radius, matching an `Input` of the same size. */
  size?: Size;
  options: Option[];
  value?: string;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  id?: string;
  /** Its name, when no visible label gives one. */
  'aria-label'?: string;
  /** Submitted with a native form through a hidden input. */
  name?: string;
  className?: string;
  /** The button, which takes focus (react-hook-form focuses it on an error). */
  ref?: Ref<HTMLButtonElement>;
  /** Where the menu is portaled; see `useSelectMenu`. */
  portalRoot?: HTMLElement | null;
  onChange?: (value: string) => void;
  onBlur?: () => void;
}

const SIZE_STYLE: Record<Size, string> = {
  xs: 'h-7 gap-1.5 px-2 text-xs rounded-md',
  sm: 'h-9 gap-2 px-2 text-sm rounded-lg',
  md: 'h-10 gap-2 px-3 text-sm rounded-xl',
  lg: 'h-12 gap-2 px-4 text-md rounded-xl',
  xl: 'h-14 gap-2 px-4 text-lg rounded-2xl',
};

const ICON_SIZE: Record<Size, number> = { xs: 14, sm: 16, md: 16, lg: 18, xl: 20 };

// The menu's radius is the option's plus its 4px padding, so they nest.
const MENU_STYLE: Record<Size, string> = {
  xs: 'rounded-lg',
  sm: 'rounded-xl',
  md: 'rounded-xl',
  lg: 'rounded-xl',
  xl: 'rounded-2xl',
};

const OPTION_STYLE: Record<Size, string> = {
  xs: 'py-1 pl-2 text-xs rounded-sm',
  sm: 'py-1.5 pl-2 text-sm rounded-lg',
  md: 'py-2 pl-3 text-sm rounded-lg',
  lg: 'py-2 pl-3 text-md rounded-lg',
  xl: 'py-2.5 pl-4 text-lg rounded-xl',
};

/**
 * Ported from Sendwend's design system.
 *
 * A select styled and sized (`xs`–`xl`) like `Input`, with the menu from `useSelectMenu`. */
export function Select({
  size = 'md',
  options,
  value,
  placeholder,
  invalid = false,
  disabled,
  id,
  name,
  className,
  ref,
  portalRoot,
  onChange,
  onBlur,
  'aria-label': ariaLabel,
}: Props) {
  const { selected, setReference, getReferenceProps, menu } = useSelectMenu({
    options,
    value,
    disabled,
    portalRoot,
    menuClassName: MENU_STYLE[size],
    optionClassName: OPTION_STYLE[size],
    iconSize: ICON_SIZE[size],
    onChange,
  });
  const buttonRef = useMergeRefs([setReference, ref]);

  return (
    <>
      <button
        id={id}
        type="button"
        ref={buttonRef}
        disabled={disabled}
        aria-invalid={invalid}
        aria-label={ariaLabel}
        {...getReferenceProps({ onBlur })}
        className={cn(
          'flex w-full items-center text-left transition-colors duration-100',
          'border border-transparent bg-textfield shadow-xs ring-1 ring-edge hover:ring-edge-strong',
          // Keyboard focus only, as Catalyst and the native select: once open, the menu shows
          // what is being picked.
          'focus-visible:border-accent-text focus-visible:ring-3 focus-visible:ring-accent-badge focus-visible:outline-hidden',
          'disabled:cursor-not-allowed disabled:opacity-60',
          invalid &&
            'border-destructive ring-3 ring-destructive/20 hover:ring-destructive/20 dark:ring-destructive/30 dark:hover:ring-destructive/30',
          SIZE_STYLE[size],
          className
        )}
      >
        {selected?.icon !== undefined && (
          <selected.icon size={ICON_SIZE[size]} aria-hidden className="shrink-0 text-secondary" />
        )}
        <span className={cn('flex-1 truncate', !selected && 'text-placeholder')}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronsUpDownIcon size={ICON_SIZE[size]} className="shrink-0 text-tertiary" />
      </button>
      {name && <input type="hidden" name={name} value={value ?? ''} />}
      {menu}
    </>
  );
}

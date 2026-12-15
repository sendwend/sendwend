import {
  FloatingFocusManager,
  type ReferenceType,
  autoUpdate,
  flip,
  offset,
  size,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useListNavigation,
  useRole,
} from '@floating-ui/react';
import { Check, ChevronsUpDown, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { cn } from '../../utils/cn';

/**
 * Custom select for header switchers, built on floating-ui rather than a
 * native `<select>`: the options carry a second, de-emphasised description
 * line, which native popups cannot render. The trigger is deliberately
 * flat — no fill until hover — so it reads as part of the header, not a form.
 */
export interface DropdownOption {
  value: string;
  label: string;
  description?: string;
  /**
   * Leading glyph, echoed on the trigger for the selected option. Optional
   * because a set with no natural iconography (Daily / Weekly / Monthly) is
   * better bare than fitted with a decorative stand-in.
   */
  icon?: LucideIcon;
}

interface Props {
  value?: string;
  options: DropdownOption[];
  onChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
}

export function Dropdown({ value, options, onChange, placeholder, className }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: 'bottom-start',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight, elements }) {
          elements.floating.style.maxHeight = `${Math.max(160, availableHeight)}px`;
        },
      }),
    ],
  });
  const {
    setFloating,
    setReference,
  }: {
    setFloating: (this: void, node: HTMLElement | null) => void;
    setReference: (this: void, node: ReferenceType | null) => void;
  } = refs;

  const listRef = useRef<(HTMLElement | null)[]>([]);
  const { getReferenceProps, getFloatingProps, getItemProps } = useInteractions([
    useClick(context),
    useDismiss(context),
    useRole(context, { role: 'listbox' }),
    useListNavigation(context, { listRef, activeIndex, onNavigate: setActiveIndex }),
  ]);

  const selected = options.find((option) => option.value === value);
  const SelectedIcon = selected?.icon;

  return (
    <>
      {/* The trigger is the design system's Select trigger at `sm`, with the option's icon. */}
      <button
        type="button"
        ref={setReference}
        className={cn(
          'flex h-9 min-w-0 items-center justify-between gap-2 rounded-lg px-2 text-left text-sm transition-colors duration-100',
          'border border-transparent bg-textfield shadow-xs ring-1 ring-edge hover:ring-edge-strong',
          'focus-visible:border-accent-text focus-visible:ring-3 focus-visible:ring-accent-badge focus-visible:outline-hidden',
          selected === undefined && 'text-placeholder',
          className
        )}
        {...getReferenceProps()}
      >
        {/* Icon and label travel together; `justify-between` only pushes the chevron away. */}
        <span className="flex min-w-0 items-center gap-1.5">
          {SelectedIcon !== undefined && (
            <SelectedIcon
              size={16}
              strokeWidth={2}
              aria-hidden
              className="shrink-0 text-secondary"
            />
          )}
          <span className="truncate">{selected?.label ?? placeholder}</span>
        </span>
        <ChevronsUpDown size={16} aria-hidden className="shrink-0 text-tertiary" />
      </button>
      {open && (
        <FloatingFocusManager context={context} modal={false}>
          <div
            ref={setFloating}
            style={floatingStyles}
            className={cn(
              'z-50 max-w-96 min-w-64 overflow-y-auto rounded-xl border border-transparent bg-card p-1',
              'shadow-lg ring-1 ring-edge outline-hidden'
            )}
            {...getFloatingProps()}
          >
            {options.map((option, index) => {
              const OptionIcon = option.icon;
              const isSelected = option.value === value;
              return (
                <button
                  key={option.value}
                  type="button"
                  ref={(node) => {
                    listRef.current[index] = node;
                  }}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={activeIndex === index ? 0 : -1}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg py-1.5 pr-2 pl-2 text-left outline-hidden',
                    activeIndex === index && 'bg-selected'
                  )}
                  {...getItemProps({
                    onClick() {
                      onChange?.(option.value);
                      setOpen(false);
                    },
                  })}
                >
                  {OptionIcon !== undefined && (
                    <OptionIcon
                      size={16}
                      strokeWidth={2}
                      aria-hidden
                      className="shrink-0 text-secondary"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    {/* One weight for every option: the accent check is what
                        marks the current value, and a bolder label on top of
                        it says the same thing twice. */}
                    <span className="block truncate text-sm text-primary">{option.label}</span>
                    {option.description !== undefined && option.description !== '' && (
                      <span className="block truncate text-xs text-muted">
                        {option.description}
                      </span>
                    )}
                  </span>
                  {isSelected && (
                    <Check
                      size={16}
                      strokeWidth={2}
                      aria-hidden
                      className="shrink-0 text-accent-text"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </FloatingFocusManager>
      )}
    </>
  );
}

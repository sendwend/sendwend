import {
  FloatingFocusManager,
  FloatingPortal,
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
  useTypeahead,
} from '@floating-ui/react';
import { CheckIcon, type LucideIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { cn } from '../../utils/cn';

export interface Option {
  value: string;
  label: string;
  /** Drawn before the label, in the menu and on the trigger, sized to the text. */
  icon?: LucideIcon;
}

interface Params {
  options: Option[];
  value?: string;
  disabled?: boolean;
  /**
   * Portal target (and theme source), `<body>` by default. Pass the element from state: `null`
   * waits for it.
   */
  portalRoot?: HTMLElement | null;
  /** The menu's radius, matched to the trigger's. */
  menuClassName?: string;
  /** Each option's text size, padding and radius, matched to the trigger's. */
  optionClassName?: string;
  /** Option icons' size in px, matched to the text beside them. */
  iconSize?: number;
  onChange?: (value: string) => void;
}

/**
 * The listbox behind `Select` and `FloatingLabelSelect`, drawn with Floating UI instead of the
 * platform's so it themes like a card. Arrow keys, Home/End and typeahead move; Enter or Space
 * picks and returns focus to the trigger. The caller renders the trigger with `setReference` and
 * `getReferenceProps`, and places `menu` anywhere.
 */
export function useSelectMenu({
  options,
  value,
  disabled,
  portalRoot,
  menuClassName,
  optionClassName,
  iconSize = 16,
  onChange,
}: Params) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const listRef = useRef<(HTMLElement | null)[]>([]);
  // Typeahead matches on the labels; filled with the item refs, which only exist while open.
  const labelsRef = useRef<(string | null)[]>([]);
  const selectedIndex = options.findIndex((option) => option.value === value);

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
        apply({ rects, availableHeight, elements }) {
          Object.assign(elements.floating.style, {
            width: `${rects.reference.width}px`,
            maxHeight: `${Math.min(availableHeight, 320)}px`,
          });
        },
      }),
    ],
  });
  // Destructured: reading them off `refs` looks like a ref access during render to the React
  // lint.
  const {
    setFloating,
    setReference,
  }: {
    setFloating: (this: void, node: HTMLElement | null) => void;
    setReference: (this: void, node: ReferenceType | null) => void;
  } = refs;

  const { getReferenceProps, getFloatingProps, getItemProps } = useInteractions([
    useClick(context, { enabled: !disabled }),
    useDismiss(context),
    useRole(context, { role: 'listbox' }),
    useListNavigation(context, {
      listRef,
      activeIndex,
      selectedIndex: selectedIndex === -1 ? null : selectedIndex,
      onNavigate: setActiveIndex,
      loop: true,
    }),
    useTypeahead(context, {
      listRef: labelsRef,
      activeIndex,
      selectedIndex: selectedIndex === -1 ? null : selectedIndex,
      onMatch: open ? setActiveIndex : undefined,
    }),
  ]);

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange?.(option.value);
    setOpen(false);
  };

  const menu = open && (
    <FloatingPortal root={portalRoot}>
      <FloatingFocusManager context={context} modal={false}>
        <div
          ref={setFloating}
          style={floatingStyles}
          {...getFloatingProps()}
          className={cn(
            'z-50 flex flex-col overflow-y-auto rounded-xl border border-transparent bg-card p-1 shadow-lg ring-1 ring-edge outline-hidden',
            menuClassName
          )}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                tabIndex={activeIndex === index ? 0 : -1}
                ref={(node) => {
                  listRef.current[index] = node;
                  labelsRef.current[index] = option.label;
                }}
                {...getItemProps({ onClick: () => choose(index) })}
                className={cn(
                  'flex items-center gap-2 rounded-lg py-2 pr-2 pl-3 text-left text-md outline-hidden',
                  optionClassName,
                  // The studio's --color-hover is a step lighter than Sendwend's; a popup on a card highlights
                  // with --color-selected (index.css).
                  activeIndex === index && 'bg-selected'
                )}
              >
                {option.icon !== undefined && (
                  <option.icon size={iconSize} aria-hidden className="shrink-0 text-secondary" />
                )}
                <span className="flex-1 truncate">{option.label}</span>
                {isSelected && <CheckIcon className="size-[1em] shrink-0 text-accent-text" />}
              </button>
            );
          })}
        </div>
      </FloatingFocusManager>
    </FloatingPortal>
  );

  return {
    open,
    selected: selectedIndex === -1 ? undefined : options[selectedIndex],
    setReference,
    getReferenceProps,
    menu,
  };
}

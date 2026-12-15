import {
  FloatingFocusManager,
  FloatingPortal,
  type Placement,
  type ReferenceType,
  autoUpdate,
  flip,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useListNavigation,
  useRole,
} from '@floating-ui/react';
import { Check, Ellipsis } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { cn } from '../../utils/cn';
import { superellipse } from '../corner-shape';

/**
 * Row-level overflow menu: a three-dot trigger opening a floating action list. `trigger` puts
 * something else in the button, drawn by `className`, for a menu that picks one of a few.
 * Clicks never reach the row underneath — the trigger stops propagation and
 * the panel renders in place above everything — so a menu inside a clickable
 * table row stays safe.
 */
export interface MenuItem {
  key: string;
  label: string;
  onSelect: () => void;
  /** Destructive actions render in the danger colour. */
  danger?: boolean;
  icon?: ReactNode;
  /** For a menu that picks one: whether this is it, shown with a check. */
  current?: boolean;
}

interface Props {
  items: MenuItem[];
  trigger?: ReactNode;
  placement?: Placement;
  'aria-label'?: string;
  className?: string;
}

export function Menu({ items, trigger, placement = 'bottom-end', className, ...aria }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement,
    whileElementsMounted: autoUpdate,
    middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })],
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
    useRole(context, { role: 'menu' }),
    useListNavigation(context, { listRef, activeIndex, onNavigate: setActiveIndex }),
  ]);

  return (
    <>
      <button
        type="button"
        ref={setReference}
        className={cn(
          trigger === undefined
            ? 'flex size-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-primary focus:outline-none'
            : 'outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30',
          'transition-colors',
          className
        )}
        style={superellipse}
        {...aria}
        title={trigger === undefined ? undefined : aria['aria-label']}
        {...getReferenceProps({
          onClick(e) {
            e.stopPropagation();
          },
        })}
      >
        {trigger ?? <Ellipsis size={16} strokeWidth={2} aria-hidden />}
      </button>
      {/* In a portal: the sidebar and the tables these sit in clip what overflows them. */}
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false}>
            <div
              ref={setFloating}
              style={floatingStyles}
              className="z-50 min-w-36 rounded-xl border border-transparent bg-card p-1 shadow-lg ring-1 ring-edge outline-hidden"
              {...getFloatingProps()}
            >
              {items.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  role={item.current === undefined ? 'menuitem' : 'menuitemradio'}
                  {...(item.current === undefined ? {} : { 'aria-checked': item.current })}
                  ref={(node) => {
                    listRef.current[index] = node;
                  }}
                  tabIndex={activeIndex === index ? 0 : -1}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm outline-hidden',
                    item.danger === true ? 'text-destructive' : 'text-primary',
                    activeIndex === index && 'bg-selected'
                  )}
                  style={superellipse}
                  {...getItemProps({
                    onClick(e) {
                      e.stopPropagation();
                      setOpen(false);
                      item.onSelect();
                    },
                  })}
                >
                  {item.icon}
                  {item.label}
                  {item.current === true && (
                    <Check size={14} strokeWidth={2} aria-hidden className="ml-auto" />
                  )}
                </button>
              ))}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}

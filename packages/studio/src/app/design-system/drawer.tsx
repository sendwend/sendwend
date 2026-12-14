import { SwatchBook, X } from 'lucide-react';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { Switch } from '../../components/switch';
import { TabList } from '../../components/tabs/tab-list';
import { cn } from '../../utils/cn';
import ColorSection from './color';
import { GridOverlay, GridSpec } from './grid';
import { MeasureKey } from './measure';
import { IconsSection, MotionSection } from './motion';
import SpacingSection from './spacing';
import { CURRENT, type DrawerTab, type Mode, PRESETS, useDesignSystem } from './state';
import TypographySection from './typography';

const TABS: { id: DrawerTab; label: string }[] = [
  { id: 'color', label: 'Color' },
  { id: 'type', label: 'Type' },
  { id: 'spacing', label: 'Spacing' },
  { id: 'motion', label: 'Motion' },
  { id: 'icons', label: 'Icons' },
  { id: 'grid', label: 'Grid' },
];

const MODES: { value: Mode; label: string }[] = [
  { value: 'both', label: 'Both' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const SURFACE = 'bg-card text-primary';

/** The theme and accent the page is viewed in, and the grid drawn over it. */
function Controls() {
  const { mode, accent, grid, setMode, setAccent, setGrid } = useDesignSystem();
  const shown = accent ?? CURRENT;
  return (
    <div className="space-y-3 border-b px-4 py-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="flex items-center gap-3">
          <span className="w-12 text-xs text-secondary">Theme</span>
          <TabList
            id="design-system-theme"
            items={MODES}
            value={mode}
            variant="segmented"
            size="sm"
            panel={false}
            label="Theme"
            onChange={setMode}
          />
        </div>
        {/* w-fit: the label stops at the switch, so the cell's empty space does not toggle it. */}
        <label className="flex w-fit items-center gap-3">
          <span className="w-12 text-xs text-secondary">Grid</span>
          <Switch checked={grid} onChange={setGrid} />
        </label>
      </div>
      <div className="flex items-start gap-3">
        <span className="w-12 pt-1.5 text-xs text-secondary">Accent</span>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-1">
            {PRESETS.map((preset) => {
              const active =
                accent?.light === preset.accent.light && accent.dark === preset.accent.dark;
              const colors = preset.accent;
              return (
                <button
                  key={preset.name}
                  type="button"
                  title={preset.name}
                  aria-label={`Accent: ${preset.name}`}
                  aria-pressed={active}
                  onClick={() => setAccent(preset.accent)}
                  className={cn(
                    'flex size-6 overflow-hidden rounded-full ring-1 ring-edge transition',
                    active && 'ring-2 ring-primary ring-offset-2 ring-offset-card'
                  )}
                >
                  <span className="h-full w-1/2" style={{ background: colors.light }} />
                  <span className="h-full w-1/2" style={{ background: colors.dark }} />
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1 text-xs text-secondary">
              light
              <input
                type="color"
                value={shown.light}
                onChange={(event) => setAccent({ ...shown, light: event.target.value })}
                className="size-6 cursor-pointer rounded-md bg-transparent"
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-secondary">
              dark
              <input
                type="color"
                value={shown.dark}
                onChange={(event) => setAccent({ ...shown, dark: event.target.value })}
                className="size-6 cursor-pointer rounded-md bg-transparent"
              />
            </label>
            {accent && (
              <button
                type="button"
                onClick={() => setAccent(null)}
                className="text-xs text-link hover:underline"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Panel({ tab }: { tab: DrawerTab }) {
  switch (tab) {
    case 'color':
      return <ColorSection />;
    case 'type':
      return <TypographySection />;
    case 'spacing':
      return <SpacingSection />;
    case 'motion':
      return <MotionSection />;
    case 'icons':
      return <IconsSection />;
    case 'grid':
      return <GridSpec />;
  }
}

/** Where the toggle rests: against the left or right edge, this far from the bottom. */
interface Dock {
  side: 'left' | 'right';
  bottom: number;
}

const DOCK_KEY = 'sendwend-studio-design-system-dock';
const EDGE = 16;
/** Pointer travel before a press counts as a drag rather than a click. */
const DRAG_THRESHOLD = 4;

/** The remembered spot, or the default one when there is none (or no storage). */
function readDock(): Dock {
  try {
    const saved = JSON.parse(localStorage.getItem(DOCK_KEY) ?? 'null') as Partial<Dock> | null;
    if (
      saved &&
      (saved.side === 'left' || saved.side === 'right') &&
      typeof saved.bottom === 'number'
    ) {
      return { side: saved.side, bottom: saved.bottom };
    }
  } catch {
    // No storage (private mode, blocked): the default spot.
  }
  return { side: 'right', bottom: EDGE };
}

/**
 * The toggle can be dragged anywhere and snaps to the nearer side edge on release, at the height
 * it was dropped (kept inside the viewport), so it can be moved off whatever it covers. The spot
 * is remembered per browser; a drag does not also open the drawer.
 */
function useDraggableDock() {
  // Read in the initializer: the studio renders only in the browser, so storage is there.
  const [dock, setDock] = useState<Dock>(readDock);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const dragged = useRef(false);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    start.current = { x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    dragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const from = start.current;
    if (!from) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (!dragged.current && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    dragged.current = true;
    setDrag({ x: from.left + dx, y: from.top + dy });
  };

  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    start.current = null;
    if (!dragged.current || !drag) return;
    const { width, height } = event.currentTarget.getBoundingClientRect();
    const side = drag.x + width / 2 < window.innerWidth / 2 ? 'left' : 'right';
    const bottom = Math.min(
      Math.max(window.innerHeight - drag.y - height, EDGE),
      window.innerHeight - height - EDGE
    );
    const next = { side, bottom } as const;
    setDock(next);
    setDrag(null);
    try {
      localStorage.setItem(DOCK_KEY, JSON.stringify(next));
    } catch {
      // Not remembered; it still moves for this visit.
    }
  };

  const style = drag
    ? { left: drag.x, top: drag.y }
    : { [dock.side]: EDGE, bottom: Math.max(dock.bottom, EDGE) };

  /** True once after a drag: the click that ends it is not a click. */
  const consumeDrag = () => {
    const was = dragged.current;
    dragged.current = false;
    return was;
  };

  return {
    style,
    dragging: drag !== null,
    consumeDrag,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
  };
}

/**
 * The foundations, beside the page rather than over it: no backdrop and no focus trap, so the
 * component stays usable while a token is being read. Escape or the close button closes it.
 */
export function FoundationsDrawer() {
  const { mode, accent, grid, open, tab, setOpen, setTab } = useDesignSystem();
  const dark = mode === 'dark';
  const toggle = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const dockable = useDraggableDock();
  // Moves focus only on a change, not on the first render.
  const wasOpen = useRef(open);

  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    // After the drawer's visibility has switched: a hidden element takes no focus.
    // Not canceled on cleanup: the guard above would skip the effect's second run.
    setTimeout(() => (open ? close : toggle).current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  return (
    <>
      {grid && <GridOverlay />}
      <button
        ref={toggle}
        type="button"
        aria-expanded={open}
        aria-controls="design-system-drawer"
        title="Drag to move it to either side"
        onClick={() => {
          if (!dockable.consumeDrag()) setOpen(true);
        }}
        {...dockable.handlers}
        style={dockable.style}
        className={cn(
          'fixed z-50 flex h-11 touch-none items-center gap-2 rounded-full border border-gray-950 bg-white pr-4 pl-3.5 text-sm font-medium text-gray-900 shadow-lg select-none hover:bg-gray-100',
          dockable.dragging ? 'cursor-grabbing shadow-xl' : 'transition-[opacity,background-color]',
          open && 'pointer-events-none opacity-0'
        )}
      >
        <SwatchBook aria-hidden size={18} />
        Foundations
      </button>
      <aside
        id="design-system-drawer"
        aria-label="Foundations"
        inert={!open}
        className={cn(
          'fixed inset-y-0 right-0 z-50 flex w-full flex-col shadow-xl sm:w-160',
          'motion-safe:duration-200',
          // Visible at once on opening (so the close button takes focus), hidden only once it has
          // slid out on closing.
          open
            ? 'translate-x-0 motion-safe:transition-[translate]'
            : 'invisible translate-x-full motion-safe:transition-[translate,visibility]'
        )}
      >
        {/* The drawer follows the theme, except the Color tab: it shows both themes side by side,
            and a `.dark` ancestor would turn its light column dark. So each surface draws its own
            left edge, in its own theme. */}
        <div className={cn(SURFACE, 'border-l', dark && 'dark')}>
          {/* 56px with its border, like the studio header, so the two lines meet. */}
          <div className="flex h-14 shrink-0 items-center justify-between border-b pr-2 pl-4">
            <h2 className="font-semibold">Foundations</h2>
            <button
              ref={close}
              type="button"
              aria-label="Close"
              onClick={() => setOpen(false)}
              className="flex size-8 items-center justify-center rounded-lg text-secondary transition hover:bg-hover hover:text-primary"
            >
              <X aria-hidden size={18} />
            </button>
          </div>
          <Controls />
          {/* Its tabs are design-system-tab-<id>, controlling design-system-panel below. */}
          <TabList
            id="design-system"
            items={TABS.map(({ id, label }) => ({ value: id, label }))}
            value={tab}
            variant="pill"
            size="sm"
            label="Foundations"
            className="flex shrink-0 border-b px-3 py-2"
            onChange={setTab}
          />
        </div>
        <div
          id="design-system-panel"
          role="tabpanel"
          aria-labelledby={`design-system-tab-${tab}`}
          className={cn(
            'min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5',
            SURFACE,
            'border-l',
            dark && tab !== 'color' && 'dark'
          )}
        >
          {/* Colors are measured again when the accent changes. */}
          <MeasureKey value={accent ? `${accent.light}${accent.dark}` : 'default'}>
            {open && <Panel tab={tab} />}
          </MeasureKey>
        </div>
      </aside>
    </>
  );
}

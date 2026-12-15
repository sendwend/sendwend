import { type ReactNode, createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * The title slot of the shell's phone bar, filled by whichever route is active.
 *
 * A route portals into a DOM slot the root owns rather than lifting state into it. Lifted state
 * looks simpler but loops: a route renders, sets the title, the root re-renders, the route (a
 * child of its Outlet) re-renders, its title node has a new identity, it sets again.
 *
 * The slot lands in state through a callback ref, and the ref is the state setter itself: a
 * callback with a new identity per render would detach and re-attach on every commit, each one a
 * real state change, and the tree would never settle ("maximum update depth exceeded").
 */
interface BarSlot {
  element: HTMLElement | null;
  ref: (element: HTMLElement | null) => void;
}

const BarContext = createContext<BarSlot | undefined>(undefined);

function useBarSlot(): BarSlot {
  const slot = useContext(BarContext);
  if (slot === undefined) throw new Error('the phone bar is only available inside its provider');
  return slot;
}

export function PageChromeProvider({ children }: { children: ReactNode }) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  return <BarContext value={{ element, ref: setElement }}>{children}</BarContext>;
}

/** For the root: the ref that makes an element the slot. */
export const useBarSlotRef = () => useBarSlot().ref;

/** Rendered by a route (through PageHeader): what the phone bar shows while it is mounted. */
export function BarTitle({ children }: { children: ReactNode }) {
  const { element } = useBarSlot();
  return element === null ? null : createPortal(children, element);
}

/** The sidebar's state and its switch, for the button at the left of every page's title row. */
export const SidebarContext = createContext<{ collapsed: boolean; toggle: () => void } | undefined>(
  undefined
);

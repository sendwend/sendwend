import { createContext } from 'react';

export type RunMarkTone = 'done' | 'forced' | 'skipped' | 'failed';

/** What a test run shows on the canvas (see components/test-run/). */
export interface CanvasRun {
  /** Canvas node ids in the order the run reached them, `__trigger` first, `__end` if it got there. */
  path: readonly string[];
  /** A pill per reached node: when the run got there, and whether it was forced or failed. */
  marks: Readonly<Record<string, { label: string; tone: RunMarkTone }>>;
  /**
   * The arm a decision is about to take, while a run is walked and stopped on it: its connector
   * lights ahead of the card it leads to. `label` names the arm as the connector does; a decision
   * that does not fork names the card it goes on to as `target` instead.
   */
  next?: { source: string; label?: string; target?: string } | undefined;
}

export const RunContext = createContext<CanvasRun | undefined>(undefined);

/** Selection is view state, not node data, so it must not enter the layout: it travels by context. */
export const SelectedContext = createContext<string | undefined>(undefined);

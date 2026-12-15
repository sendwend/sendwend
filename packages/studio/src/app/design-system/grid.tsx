import { useEffect, useState } from 'react';
import { cn } from '../../utils/cn';
import { GRID_CONTENT, GRID_SPEC } from './data';
import { Group } from './ui';

type Row = (typeof GRID_SPEC)[number];

/**
 * The window's width (what media queries answer to) and the layout width (the same less a
 * classic scrollbar: what the overlay is drawn across). Null on the server and before mount.
 */
function useViewport() {
  const [size, setSize] = useState<{ viewport: number; layout: number } | null>(null);
  useEffect(() => {
    const read = () =>
      setSize({
        viewport: window.innerWidth,
        layout: document.documentElement.clientWidth,
      });
    read();
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  return size;
}

/** The row a width falls in: each design applies from its own width up to the next one's. */
function rowFor(width: number): Row {
  return [...GRID_SPEC].reverse().find((row) => width >= row.from) ?? GRID_SPEC[0];
}

/** The content column for a row at a layout width: margins on both sides, capped and centered. */
function contentWidth(row: Row, layout: number) {
  return Math.min(GRID_CONTENT, layout - 2 * row.margin);
}

/** The grid standard, with the row the window falls in in bold. */
export function GridSpec() {
  const size = useViewport();
  const current = size ? rowFor(size.viewport) : null;
  return (
    <>
      <p className="mb-6 text-xs text-secondary">
        The grid standard shared with Sendwend. The Grid switch above draws it over the page being
        viewed, so the overlay shows where a layout differs.
      </p>
      <Group
        title="Spec"
        note={`Each design applies from its own width up to the next one's. Content is capped at ${GRID_CONTENT}px and centered; columns share what the margins and gutters leave.`}
      >
        <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 font-mono text-xs">
          <span>
            Frame {current?.frame ?? '…'} · Content{' '}
            {size && current ? contentWidth(current, size.layout) : '…'}
          </span>
          <span className="text-secondary">Viewport {size?.viewport ?? '…'}</span>
        </div>
        <table className="w-full text-left text-xs">
          <thead className="text-secondary">
            <tr className="border-b">
              <th className="py-2 pr-3 font-medium">Design</th>
              <th className="px-3 py-2 font-medium">Columns</th>
              <th className="px-3 py-2 font-medium">Gutter</th>
              <th className="py-2 pl-3 font-medium">Margin</th>
            </tr>
          </thead>
          <tbody>
            {GRID_SPEC.map((row) => (
              <tr
                key={row.name}
                aria-current={row === current ? 'true' : undefined}
                className={cn('border-b', row === current && 'font-bold')}
              >
                <td className="py-2 pr-3">
                  {row.name} {row.frame}
                </td>
                <td className="px-3 py-2 tabular-nums">{row.columns}</td>
                <td className="px-3 py-2 tabular-nums">{row.gutter}</td>
                <td className="py-2 pl-3 tabular-nums">{row.margin}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Group>
    </>
  );
}

/**
 * Translucent column guides over the whole window, drawn from the spec row the window falls in.
 * Above the page and click-through, so the page under it still works.
 */
export function GridOverlay() {
  const size = useViewport();
  if (!size) return null;
  const row = rowFor(size.viewport);
  const width = contentWidth(row, size.layout);
  return (
    <div
      aria-hidden
      data-grid-overlay
      className="pointer-events-none fixed inset-y-0 left-0 z-40"
      style={{ width: size.layout }}
    >
      <div
        className="mx-auto grid h-full"
        style={{
          width,
          gridTemplateColumns: `repeat(${row.columns}, minmax(0, 1fr))`,
          columnGap: row.gutter,
        }}
      >
        {Array.from({ length: row.columns }, (_, index) => (
          <div
            key={index}
            className="h-full bg-red-500/10 ring-1 ring-red-500/25 ring-inset dark:bg-red-400/10"
          />
        ))}
      </div>
    </div>
  );
}

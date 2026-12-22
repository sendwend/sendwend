import type { ReactNode } from 'react';
import { cn } from '../utils/cn';
import { superellipse } from './corner-shape';

/**
 * A card floating over the workflow canvas at its right (a node's details, the test run): as tall
 * as its content, at most the canvas's height, with its header fixed and its body scrolling.
 */
export function CanvasPanel({
  label,
  className,
  children,
}: {
  label?: string;
  /** Its width. */
  className: string;
  children: ReactNode;
}) {
  return (
    <aside
      className={cn(
        'flex max-h-full flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-[0_4px_12px_var(--color-card-shadow)]',
        className
      )}
      style={superellipse}
      aria-label={label}
    >
      {children}
    </aside>
  );
}

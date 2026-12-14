import { type ComponentType, type SVGProps, useEffect, useState } from 'react';
import { cn } from '../utils/cn';

/*
 * Country flags, lazy per code: 265 SVGs live in the glob, and eagerly
 * bundling a megabyte of vector flags for the one or two a drawer shows would
 * be absurd. Each flag module loads on first render of its code and is cached
 * by the module system from then on. vite-only (glob + svgr) — this component
 * is app-internal and deliberately not part of the library exports.
 */
type FlagComponent = ComponentType<SVGProps<SVGSVGElement>>;

const FLAGS: Partial<Record<string, () => Promise<FlagComponent>>> =
  import.meta.glob<FlagComponent>('../app/assets/flags/*.svg', {
    query: '?react',
    import: 'default',
  });

export interface FlagProps {
  /** ISO 3166-1 alpha-2, case-insensitive. Unknown codes render nothing. */
  code: string;
  /** The flag's box: size and radius (the hairline follows the radius). */
  className?: string;
}

export function Flag({ code, className }: FlagProps) {
  const key = `../app/assets/flags/${code.toUpperCase()}.svg`;
  const load = Object.hasOwn(FLAGS, key) ? FLAGS[key] : undefined;
  const [loaded, setLoaded] = useState<{
    load: typeof load;
    Component: ComponentType<SVGProps<SVGSVGElement>>;
  }>();

  useEffect(() => {
    if (load === undefined) return;
    let alive = true;
    void load().then((Component) => {
      if (alive) setLoaded({ load, Component });
    });
    return () => {
      alive = false;
    };
  }, [load]);

  const Component = loaded !== undefined && loaded.load === load ? loaded.Component : undefined;
  if (Component === undefined) return null;
  /*
   * A 0.5px hairline drawn on top of the flag, so all-white flags (JP, …) keep an edge on a white
   * card. It has to be an overlay: an inset ring on the SVG itself is painted under the SVG's
   * content, and the flag's own white fill covers it. The box should be 3:2 like the SVGs, so
   * the flag fills it and the line sits on the flag's edge.
   */
  return (
    <span
      aria-hidden
      className={cn(
        'relative inline-flex shrink-0 overflow-hidden',
        'after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit]',
        'after:ring-[0.5px] after:ring-black/25 after:ring-inset dark:after:ring-white/30',
        className
      )}
    >
      <Component className="size-full" />
    </span>
  );
}

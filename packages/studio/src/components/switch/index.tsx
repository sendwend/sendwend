import { useState } from 'react';
import { cn } from '../../utils/cn';

interface Props {
  /** `default` is the default button's black / white; `accent` is the brand color. */
  variant?: 'default' | 'accent';
  checked: boolean;
  /** Accessible name, rendered as `aria-label`; pass it when no visible label is associated. */
  label?: string;
  className?: string;
  onChange: (checked: boolean) => void;
}

// Checked track, its focus ring, and the checked thumb. As in Catalyst, both rings are a deeper
// shade of the track (black/15), so the checked track keeps an edge and no light seam shows around
// the thumb; the accent's dark track needs no edge on the dark page. The default inverts in dark
// (white track, black thumb), whose ring and shadow are dropped as they read as a gray halo.
const VARIANT_STYLE = {
  default: {
    track: 'bg-black inset-ring-black/15 dark:bg-white',
    focus: 'focus-visible:ring-black/20 dark:focus-visible:ring-white/30',
    thumb: 'ring-black/90 dark:bg-black dark:shadow-none dark:ring-transparent',
  },
  accent: {
    track: 'bg-accent inset-ring-black/15 dark:inset-ring-transparent',
    focus: 'focus-visible:ring-accent-badge',
    thumb: 'ring-black/15',
  },
};

/**
 * A native checkbox with `role="switch"`, drawn as a track with the thumb laid over it: the
 * `<input>` keeps Space to toggle, focus, forced colors and the on/off state for screen readers.
 */
export function Switch({ variant = 'default', checked, label, className, onChange }: Props) {
  // Animates the track color only while toggling, so a theme switch or first render doesn't
  // fade it; cleared when the thumb finishes sliding.
  const [changing, setChanging] = useState(false);

  return (
    <span
      className={cn('relative inline-flex shrink-0', className)}
      onTransitionEnd={() => setChanging(false)}
    >
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        aria-label={label}
        onChange={(event) => {
          setChanging(true);
          onChange(event.target.checked);
        }}
        className={cn(
          // As Catalyst: 40×24 for touch below `sm`, 32×20 above, a 3px inset around the thumb.
          'm-0 h-6 w-10 appearance-none sm:h-5 sm:w-8',
          // Edge inside, unlike the other controls: an outer ring blends into the gray track,
          // hiding its hover darkening. `inset-ring` leaves `ring` free for the focus ring.
          'inset-ring',
          checked
            ? VARIANT_STYLE[variant].track
            : 'bg-gray-200 inset-ring-edge hover:inset-ring-edge-strong dark:bg-white/5',
          'transition-colors ease-in-out',
          changing ? 'duration-200' : 'duration-0',
          'rounded-full focus:outline-none',
          'focus-visible:ring-3',
          VARIANT_STYLE[variant].focus
        )}
      />
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-[3px] left-[3px] size-4.5 sm:size-3.5',
          checked ? 'translate-x-4 sm:translate-x-3' : 'translate-x-0',
          'transition duration-200 ease-in-out',
          // The transparent border is drawn in forced-colors mode, so the thumb doesn't vanish.
          'pointer-events-none rounded-full border border-transparent bg-white shadow-sm ring-1',
          checked ? VARIANT_STYLE[variant].thumb : 'ring-edge'
        )}
      />
    </span>
  );
}

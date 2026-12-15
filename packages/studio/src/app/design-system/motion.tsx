import { ArrowRight, Check, Copy, Search, Settings, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/button';
import { cn } from '../../utils/cn';
import { DURATIONS, EASINGS, ICON_SIZES } from './data';
import { Group, Mono } from './ui';

/** Each duration moves a dot the same distance, so the speeds can be compared side by side. */
export function MotionSection() {
  const [moved, setMoved] = useState(false);
  return (
    <>
      <p className="mb-2 text-xs text-secondary">
        There are no motion tokens: components write Tailwind durations and easings. Three durations
        cover nearly everything, each with one job.
      </p>
      <Group
        title="Durations"
        aside={
          <Button size="xs" variant="outline" onClick={() => setMoved((value) => !value)}>
            Play
          </Button>
        }
        note="A bare transition is 150ms. The longer the distance or the larger the surface, the longer the duration; nothing a person waits on runs past 300ms."
      >
        <div className="space-y-4">
          {DURATIONS.map((duration) => (
            <div key={duration.cls}>
              <div className="flex items-baseline gap-2 text-xs">
                <Mono className="font-medium">{duration.cls}</Mono>
                <span className="text-secondary">{duration.ms}ms</span>
              </div>
              <div className="mt-1 text-xs text-secondary">{duration.where}</div>
              <div className="relative mt-2 h-3 rounded-full bg-hover">
                <div
                  className={cn(
                    'absolute top-0 left-0 size-3 rounded-full bg-accent-text transition-[left] ease-in-out',
                    moved && 'left-[calc(100%-0.75rem)]'
                  )}
                  style={{ transitionDuration: `${duration.ms}ms` }}
                />
              </div>
            </div>
          ))}
        </div>
      </Group>

      <Group
        title="Easing"
        note="Tailwind's curves. A bare transition uses the default (ease-in-out's curve)."
      >
        <div className="space-y-2">
          {EASINGS.map((easing) => (
            <div key={easing.cls} className="text-xs">
              <Mono className="font-medium">{easing.cls}</Mono>
              <div className="text-secondary">{easing.where}</div>
            </div>
          ))}
        </div>
      </Group>

      <Group
        title="What to transition"
        note="Name the properties: transition-colors for hover and press, transition-transform or transition-opacity for movement. transition-all also animates layout changes nobody asked for."
      >
        <Mono>transition-colors · transition-transform · transition-opacity</Mono>
      </Group>

      <Group
        title="Reduced motion"
        note="Anything that loops or travels stops under motion-reduce:; short color and opacity changes may stay."
      >
        <Mono>
          motion-reduce:hidden · motion-reduce:transition-none · motion-reduce:animate-none
        </Mono>
      </Group>
    </>
  );
}

const SAMPLES = [
  { icon: Copy, label: 'Copy' },
  { icon: Search, label: 'Search' },
  { icon: Check, label: 'Saved' },
  { icon: Trash2, label: 'Delete' },
  { icon: Settings, label: 'Settings' },
  { icon: ArrowRight, label: 'Next' },
];

/** Lucide at its default stroke, sized to the text beside it. */
export function IconsSection() {
  return (
    <>
      <p className="mb-2 text-xs text-secondary">
        Icons are lucide-react at stroke 2, its default. An icon beside text is sized to the
        text&apos;s line, not its letters, and takes the text&apos;s color (text-secondary when
        gray).
      </p>
      <Group
        title="Size beside text"
        note="Pass size-* (or size={n}). Gap: gap-1.5 at xs and sm, gap-2 from md."
      >
        <div className="space-y-3">
          {ICON_SIZES.map((row) => (
            <div key={row.text} className="flex items-center gap-4">
              <div
                className={cn(
                  'flex w-36 shrink-0 items-center',
                  row.text,
                  row.text === 'text-xs' || row.text === 'text-sm' ? 'gap-1.5' : 'gap-2'
                )}
              >
                <Copy size={row.px} aria-hidden className="shrink-0" />
                Copy link
              </div>
              <div className="min-w-0 text-xs">
                <Mono className="font-medium">
                  {row.text} → {row.px}px
                </Mono>
                <div className="text-secondary">{row.where}</div>
              </div>
            </div>
          ))}
        </div>
      </Group>

      <Group
        title="Standalone"
        note="An icon with no label is a button of its own: 20px in a 36px (size-9) hit area, with an aria-label."
      >
        <div className="flex flex-wrap items-center gap-2">
          {SAMPLES.map(({ icon: Icon, label }) => (
            <button
              key={label}
              type="button"
              aria-label={label}
              className="flex size-9 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-hover hover:text-primary"
            >
              <Icon size={20} aria-hidden />
            </button>
          ))}
        </div>
      </Group>
    </>
  );
}

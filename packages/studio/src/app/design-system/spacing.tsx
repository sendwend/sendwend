import { cn } from '../../utils/cn';
import { RADII, SHADOWS, SPACING_STEPS } from './data';
import { Group, Mono } from './ui';

export default function SpacingSection() {
  return (
    <>
      <p className="mb-2 text-xs text-secondary">
        There are no spacing, radius or layout tokens: components write Tailwind steps directly.
        What follows is the set they draw from.
      </p>
      <Group title="Spacing steps in use" note="1 unit = 0.25rem = 4px.">
        <div className="space-y-1">
          {SPACING_STEPS.map((step) => (
            <div key={step} className="flex items-center gap-3">
              <Mono className="w-8 shrink-0 text-right text-secondary">{step}</Mono>
              <Mono className="w-10 shrink-0 text-secondary">{step * 4}px</Mono>
              <div
                className="h-2.5 rounded-sm bg-accent/60"
                style={{ width: `${step * 0.25}rem` }}
              />
            </div>
          ))}
        </div>
      </Group>

      <Group title="Radius" note="Six steps; cards are 2xl, controls inside them xl or lg.">
        <div className="space-y-3">
          {RADII.map((radius) => (
            <div key={radius.cls} className="flex items-center gap-4">
              <div
                className={cn(
                  'size-20 shrink-0 border border-transparent bg-card ring-1 ring-edge',
                  radius.cls
                )}
              />
              <div className="min-w-0 text-xs">
                <Mono className="font-medium">{radius.cls}</Mono>
                <span className="text-secondary">
                  {' '}
                  · {radius.px === 9999 ? 'full' : `${radius.px}px`}
                </span>
                <div className="text-secondary">{radius.where}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-6 text-xs font-medium">Nested corners are concentric</div>
        <p className="mt-1 text-xs text-secondary">
          Inner radius = outer radius − the gap between them, so both curves share a center. The
          Dialog: a 32px panel, controls 12px in, so 20px, a 40px pill.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-4">
          {[
            { label: 'concentric: 32 − 12 = 20', inner: 'rounded-[20px]' },
            { label: 'not: 12 inside 32', inner: 'rounded-xl' },
          ].map(({ label, inner }) => (
            <div key={label}>
              <div className="rounded-[32px] border border-transparent bg-card p-3 pt-10 ring-1 ring-edge">
                <div className={cn('h-10 bg-accent-badge', inner)} />
              </div>
              <div className="mt-2 text-xs text-secondary">{label}</div>
            </div>
          ))}
        </div>
      </Group>

      <Group
        title="Elevation"
        note="index.css's layered shadow scale, as Sendwend: gray-900 at 1× in light, black at 3× in dark. Cards and canvases carry none (a 1px edge only); floating layers keep theirs."
      >
        <div className="grid grid-cols-2 gap-4">
          {SHADOWS.map((shadow) => (
            <div key={shadow.cls} className="min-w-0">
              <div
                className={cn(
                  'flex h-14 items-center justify-center rounded-xl border border-transparent bg-card ring-1 ring-edge',
                  shadow.cls
                )}
              >
                <Mono>{shadow.cls}</Mono>
              </div>
              <div className="mt-2 text-xs text-secondary">{shadow.where}</div>
            </div>
          ))}
        </div>
      </Group>

      <Group
        title="Edges"
        note="A divider is a border (--color-border). A surface's outline is a transparent 1px border plus ring-1 ring-edge (translucent, reads on any background); hover strengthens it to ring-edge-strong."
      >
        <div className="space-y-2 text-xs">
          <div className="rounded-xl border p-3">
            <Mono>border</Mono> (1px solid --color-border)
          </div>
          <div className="rounded-xl border border-transparent p-3 ring-1 ring-edge">
            <Mono>border-transparent ring-1 ring-edge</Mono>
          </div>
          <div className="rounded-xl border border-transparent p-3 ring-1 ring-edge-strong">
            <Mono>ring-1 ring-edge-strong</Mono> (hover)
          </div>
        </div>
      </Group>
    </>
  );
}

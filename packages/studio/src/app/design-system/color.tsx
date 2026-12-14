import type { ReactNode } from 'react';
import { cn } from '../../utils/cn';
import {
  ACCENT,
  CANVAS,
  CHART,
  CONTRAST_PAIRS,
  type ContrastPair,
  GRAY_STEPS,
  LINES,
  PAGE,
  STATUS,
  SURFACES,
  type Swatch,
  TEXT_COLORS,
} from './data';
import { alphaOf, apca, composite, contrast, hex, useProbes } from './measure';
import { PRESETS, Theme, accentStyle } from './state';
import { Group, Mono } from './ui';

/** Token, then one column per theme. */
const ROW = 'grid grid-cols-[minmax(0,1fr)_4.75rem_4.75rem] items-start gap-x-2';

function ThemeHead() {
  return (
    <div className={cn(ROW, 'mb-2 text-xs text-secondary')}>
      <span>Token</span>
      <span>Light</span>
      <span>Dark</span>
    </div>
  );
}

/** A token's color in one theme, on that theme's page color: what a reader sees, as hex. */
function SwatchCell({ swatch, dark }: { swatch: Swatch; dark: boolean }) {
  const [ref, values] = useProbes();
  const [page, css] = values ?? [];
  const rgb = page && css ? composite([page, css]) : null;
  const alpha = css ? alphaOf(css) : 1;
  return (
    <Theme dark={dark} className="rounded-lg p-1 ring-1 ring-edge">
      <div ref={ref} title={css}>
        <span data-probe aria-hidden className={cn('hidden', PAGE)} />
        <div data-probe className={cn('h-6 rounded-md', swatch.probe)} />
        <Mono className="mt-1 block text-[11px] text-secondary">
          {rgb ? hex(rgb) : '…'}
          {alpha < 1 && ` ${Math.round(alpha * 100)}%`}
        </Mono>
      </div>
    </Theme>
  );
}

function SwatchRows({ swatches }: { swatches: Swatch[] }) {
  return (
    <div>
      <ThemeHead />
      <div className="space-y-2">
        {swatches.map((swatch) => (
          <div key={swatch.name} className={ROW}>
            <div className="min-w-0">
              <Mono className="font-medium">{swatch.name}</Mono>
              <Mono className="block text-secondary">{swatch.usage}</Mono>
              {swatch.note && <p className="text-xs text-secondary">{swatch.note}</p>}
            </div>
            <SwatchCell swatch={swatch} dark={false} />
            <SwatchCell swatch={swatch} dark />
          </div>
        ))}
      </div>
    </div>
  );
}

function GrayRamp() {
  const [ref, values] = useProbes();
  return (
    <div ref={ref} className="grid grid-cols-6 gap-2">
      {GRAY_STEPS.map((step, index) => {
        const css = values?.[index];
        const rgb = css ? composite([css]) : null;
        return (
          <div key={step} className="min-w-0">
            <div
              data-probe
              className="h-8 rounded-md ring-1 ring-edge"
              style={{ background: `var(--color-gray-${step})` }}
            />
            <Mono className="mt-1 block">{step}</Mono>
            <Mono className="block text-[11px] text-secondary">{rgb ? hex(rgb) : '…'}</Mono>
          </div>
        );
      })}
    </div>
  );
}

function ContrastCell({ pair, dark }: { pair: ContrastPair; dark: boolean }) {
  const [ref, values] = useProbes();
  const [fg, ...layers] = values ?? [];
  const bg = values ? composite(layers) : null;
  // The text color over the same layers, in case it is translucent itself.
  const text = values && fg ? composite([...layers, fg]) : null;
  const ratio = bg && text ? contrast(text, bg) : null;
  const pass = ratio !== null && ratio >= pair.min;
  return (
    <Theme dark={dark} className="rounded-lg p-1 ring-1 ring-edge">
      <div ref={ref}>
        {/* The probes: the text color first, then the layers under it, bottom first. */}
        <span data-probe aria-hidden className={cn('hidden', pair.fg)} />
        {pair.bg.map((layer) => (
          <span key={layer} data-probe aria-hidden className={cn('hidden', layer)} />
        ))}
        <span
          className={cn(
            'flex h-6 items-center justify-center rounded-md text-xs font-medium',
            pair.sample
          )}
        >
          Aa
        </span>
        <Mono
          className={cn(
            'mt-1 block text-[11px]',
            ratio === null || pass ? 'text-secondary' : 'font-semibold text-destructive'
          )}
        >
          {ratio === null ? '…' : `${ratio.toFixed(2)}${pass ? '' : ' ✕'}`}
        </Mono>
      </div>
    </Theme>
  );
}

function ContrastRows() {
  return (
    <div>
      <div className={cn(ROW, 'mb-2 text-xs text-secondary')}>
        <span>Pair</span>
        <span>Light</span>
        <span>Dark</span>
      </div>
      <div className="space-y-2">
        {CONTRAST_PAIRS.map((pair) => (
          <div key={pair.label} className={ROW}>
            <div className="min-w-0 text-xs">
              <div className="font-medium">{pair.label}</div>
              <div className="text-secondary">
                {pair.where} · needs {pair.min}:1
              </div>
            </div>
            <ContrastCell pair={pair} dark={false} />
            <ContrastCell pair={pair} dark />
          </div>
        ))}
      </div>
    </div>
  );
}

/** An accent fill and the text on it, as Button's accent variant draws them, with both ratios. */
function OnAccentSample({ color, dark }: { color?: string; dark: boolean }) {
  const [ref, values] = useProbes();
  const [fillCss, textCss] = values ?? [];
  const fill = fillCss ? composite([fillCss]) : null;
  const text = textCss ? composite([textCss]) : null;
  const ratio = fill && text ? contrast(fill, text) : null;
  const lc = fill && text ? apca(text, fill) : null;
  return (
    <Theme dark={dark} className="flex items-center gap-2 px-3 py-2">
      <div ref={ref} style={color ? accentStyle(color, dark) : undefined} className="contents">
        <span data-probe aria-hidden className="hidden bg-accent" />
        <span data-probe aria-hidden className="hidden bg-on-accent" />
        <span className="rounded-full bg-accent px-3 py-1 text-xs font-medium text-on-accent ring-1 ring-accent-dark">
          Run workflow
        </span>
        <span className="font-mono text-[11px] whitespace-nowrap text-secondary">
          {ratio !== null && lc !== null ? (
            <>
              <span className={cn(ratio < 4.5 && 'text-destructive')}>{ratio.toFixed(1)}:1</span>
              {' · '}
              <span className={cn(Math.abs(lc) < 60 && 'text-destructive')}>Lc {Math.abs(lc)}</span>
            </>
          ) : (
            '…'
          )}
        </span>
      </div>
    </Theme>
  );
}

/** The soft fill (--color-accent-badge) and its text, with the ratio between them. */
function SoftSample({ color, dark }: { color?: string; dark: boolean }) {
  const [ref, values] = useProbes();
  const [page, badge, text] = values ?? [];
  const under = page && badge ? composite([page, badge]) : null;
  const over = text ? composite([text]) : null;
  const ratio = under && over ? contrast(under, over) : null;
  return (
    <Theme dark={dark} className="flex items-center gap-2 px-3 py-2">
      <div ref={ref} style={color ? accentStyle(color, dark) : undefined} className="contents">
        <span data-probe aria-hidden className={cn('hidden', PAGE)} />
        <span data-probe aria-hidden className="hidden bg-accent-badge" />
        <span data-probe aria-hidden className="hidden bg-accent-text" />
        <span className="rounded-md bg-accent-badge px-3 py-1 text-xs font-medium text-accent-text">
          Running
        </span>
        <span
          className={cn(
            'font-mono text-[11px] whitespace-nowrap',
            ratio && ratio < 4.5 ? 'text-destructive' : 'text-secondary'
          )}
        >
          {ratio ? `${ratio.toFixed(1)}:1 · ${Math.round(alphaOf(badge ?? '') * 100)}% tint` : '…'}
        </span>
      </div>
    </Theme>
  );
}

/** A text field as it looks focused (Input's focus-visible classes, drawn statically). */
function FocusSample({ color, dark }: { color?: string; dark: boolean }) {
  const [ref, values] = useProbes();
  const [page, border] = values ?? [];
  const under = page ? composite([page]) : null;
  const edge = border ? composite([border]) : null;
  const ratio = under && edge ? contrast(under, edge) : null;
  return (
    <Theme dark={dark} className="flex items-center gap-2 px-3 py-2">
      <div ref={ref} style={color ? accentStyle(color, dark) : undefined} className="contents">
        <span data-probe aria-hidden className={cn('hidden', PAGE)} />
        <span data-probe aria-hidden className="hidden bg-accent-text" />
        <span className="flex h-8 w-28 items-center rounded-lg border border-accent-text bg-textfield px-2.5 text-xs text-placeholder shadow-xs ring-3 ring-accent-badge">
          Focused
        </span>
        <span
          className={cn(
            'font-mono text-[11px] whitespace-nowrap',
            ratio && ratio < 3 ? 'text-destructive' : 'text-secondary'
          )}
        >
          {ratio ? `${ratio.toFixed(1)}:1 edge` : '…'}
        </span>
      </div>
    </Theme>
  );
}

const PRESET_ROWS: { name: string; shade?: string; light?: string; dark?: string }[] = [
  { name: 'Current' },
  ...PRESETS.map((preset) => ({
    name: preset.name,
    shade: preset.shade,
    light: preset.accent.light,
    dark: preset.accent.dark,
  })),
];

/** One row per preset (and the current accent), with a cell per column. */
/**
 * One row per preset (and the current accent), with a cell per column: a grid drawn as a table,
 * its 1px lines the gap between square cells (each sample cell carries its theme's page color).
 */
function PresetRows({
  columns,
  cell,
}: {
  columns: string[];
  cell: (row: (typeof PRESET_ROWS)[number], column: number) => ReactNode;
}) {
  return (
    <div className="grid grid-cols-[auto_1fr_1fr] gap-px border bg-border text-xs">
      <span className="bg-card" />
      {columns.map((column) => (
        <span key={column} className="bg-card px-3 py-1.5 text-secondary">
          {column}
        </span>
      ))}
      {PRESET_ROWS.map((row) => (
        <div key={row.name} className="contents">
          <div className="flex items-center bg-card px-3">
            <Mono className="text-xs break-normal whitespace-nowrap">
              {row.name}
              {row.shade && <span className="text-secondary"> {row.shade}</span>}
            </Mono>
          </div>
          {columns.map((column, index) => (
            <div key={column} className="contents">
              {cell(row, index)}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const WCAG_LEVELS: { what: string; aa: string; aaa: string }[] = [
  { what: 'Body text', aa: '4.5:1', aaa: '7:1' },
  { what: 'Large text (24px, or 18.66px bold)', aa: '3:1', aaa: '4.5:1' },
  { what: 'Controls, icons, focus rings (non-text)', aa: '3:1', aaa: '—' },
];

const APCA_LEVELS: { lc: string; what: string }[] = [
  { lc: '90', what: 'Preferred for body text' },
  { lc: '75', what: 'Minimum for body text' },
  { lc: '60', what: 'Minimum for other content text, such as button labels' },
  { lc: '45', what: 'Large text and headlines' },
  { lc: '30', what: 'Non-text: borders, icons, placeholder' },
];

function ContrastStandards() {
  return (
    <div className="space-y-5">
      <table className="w-full text-xs">
        <thead className="text-left text-secondary">
          <tr>
            <th className="pb-1.5 font-normal">WCAG 2</th>
            <th className="pb-1.5 font-normal">AA</th>
            <th className="pb-1.5 font-normal">AAA</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {WCAG_LEVELS.map((level) => (
            <tr key={level.what}>
              <td className="py-1.5 pr-2">{level.what}</td>
              <td className="py-1.5 pr-2">
                <span className="font-mono whitespace-nowrap">{level.aa}</span>
              </td>
              <td className="py-1.5">
                <span className="font-mono whitespace-nowrap">{level.aaa}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="w-full text-xs">
        <thead className="text-left text-secondary">
          <tr>
            <th className="pb-1.5 font-normal">APCA |Lc|</th>
            <th className="pb-1.5 font-normal">Use</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {APCA_LEVELS.map((level) => (
            <tr key={level.lc}>
              <td className="py-1.5 pr-2">
                <span className="font-mono">{level.lc}</span>
              </td>
              <td className="py-1.5">{level.what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ColorSection() {
  return (
    <>
      <p className="mb-6 text-xs text-secondary">
        Every value is read from the browser (computed style drawn to a canvas pixel, over the
        theme&apos;s page color), so it follows index.css and the accent override above. A
        percentage is the token&apos;s own opacity. This tab shows both themes side by side, so it
        stays light whatever the theme setting.
      </p>
      <Group
        title="Contrast standards"
        note="What the ratios on this tab are judged by. WCAG 2 has no level A contrast rule: contrast starts at AA (1.4.3, 1.4.11) and AAA (1.4.6). Large text is 24px, or 18.66px bold. APCA (the WCAG 3 draft) gives a lightness contrast Lc instead, read as its absolute value."
      >
        <ContrastStandards />
      </Group>
      <Group
        title="Gray ramp"
        note="Tailwind's zinc, renamed gray in index.css (the same ramp as Sendwend). Light surfaces use 50 to 200, dark ones 800 to 950."
      >
        <GrayRamp />
      </Group>
      <Group title="Surfaces">
        <SwatchRows swatches={SURFACES} />
      </Group>
      <Group title="Text">
        <SwatchRows swatches={TEXT_COLORS} />
      </Group>
      <Group
        title="Lines"
        note="--color-border draws dividers; --color-edge is the translucent outline drawn as ring-1 around a transparent 1px border."
      >
        <SwatchRows swatches={LINES} />
      </Group>
      <Group
        title="Accent and its tints"
        note="--color-accent is lime-300 in both themes. The tints are derived with relative oklch, so they follow any override."
      >
        <SwatchRows swatches={ACCENT} />
      </Group>
      <Group
        title="Text on accent"
        note="--color-on-accent: white while the accent's oklch lightness is at most 0.71, above it a dark shade of the accent's hue (L 0.25, a third of its chroma), as Catalyst pairs its light colors with 950 text. Each preset is at Catalyst's shade for that hue, so its text matches Catalyst's. Beside each: the WCAG 2 ratio (red below 4.5:1) and the APCA |Lc| (red below 60), as in Contrast standards above. WCAG 2 overrates dark text on mid-tone fills such as green-600, where APCA prefers white. Current follows the accent picked above."
      >
        <PresetRows
          columns={['Light', 'Dark']}
          cell={(row, column) => (
            <OnAccentSample color={column === 0 ? row.light : row.dark} dark={column === 1} />
          )}
        />
      </Group>
      <Group
        title="Soft on the accent tint"
        note="--color-accent-badge under --color-accent-text, as a badge or soft button draws them. The tint's opacity follows the accent's lightness (shown after the ratio); a ratio below 4.5 turns red."
      >
        <PresetRows
          columns={['Light', 'Dark']}
          cell={(row, column) => (
            <SoftSample color={column === 0 ? row.light : row.dark} dark={column === 1} />
          )}
        />
      </Group>
      <Group
        title="Focused field"
        note="A field's focus as Sendwend draws it: a 1px --color-accent-text border inside a 3px --color-accent-badge ring. The ratio is the border against the page, a non-text edge held to 3:1 (red below)."
      >
        <PresetRows
          columns={['Light', 'Dark']}
          cell={(row, column) => (
            <FocusSample color={column === 0 ? row.light : row.dark} dark={column === 1} />
          )}
        />
      </Group>
      <Group title="Status" note="Errors and destructive actions; done and passed.">
        <SwatchRows swatches={STATUS} />
      </Group>
      <Group
        title="Workflow canvas"
        note="The canvas's background, connectors and dot grid; the six icon colors mark node categories."
      >
        <SwatchRows swatches={CANVAS} />
      </Group>
      <Group
        title="Charts"
        note="The series ramp deepens as the funnel narrows, and inverts in dark."
      >
        <SwatchRows swatches={CHART} />
      </Group>
      <Group
        title="Contrast"
        note="WCAG 2 ratios, computed from the composited colors. Body text needs 4.5:1; the edge ring is a non-text boundary, held to 3:1. A cross marks a failure."
      >
        <ContrastRows />
      </Group>
    </>
  );
}

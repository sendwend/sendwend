/*
 * The static half of the design system, ported from Sendwend's: the token lists the drawer renders and the specs it states. Every color
 * and type size is read from the browser at render time, so these lists only name what to measure.
 */

/* ----------------------------------- Color ----------------------------------- */

export interface Swatch {
  /** The CSS variable, or what the color is when it is not a token. */
  name: string;
  /** A Tailwind class that paints the color as a background: what the drawer measures. */
  probe: string;
  /** The class a component writes to use it. */
  usage: string;
  note?: string;
}

export const GRAY_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

/** The studio's page color: the backdrop under every card. */
export const PAGE = 'bg-page';

export const SURFACES: Swatch[] = [
  {
    name: '--color-page',
    probe: 'bg-page',
    usage: 'bg-page',
    note: 'The backdrop: gray-50 in light, black in dark.',
  },
  {
    name: '--color-card',
    probe: 'bg-card',
    usage: 'bg-card',
    note: 'Cards, the rail, the header.',
  },
  { name: '--color-hover', probe: 'bg-hover', usage: 'hover:bg-hover' },
  { name: '--color-selected', probe: 'bg-selected', usage: 'bg-selected' },
  { name: '--color-textfield', probe: 'bg-textfield', usage: 'bg-textfield' },
  { name: '--color-img', probe: 'bg-img', usage: 'bg-img', note: 'Image placeholders.' },
];

export const TEXT_COLORS: Swatch[] = [
  { name: '--color-primary', probe: 'bg-primary', usage: 'text-primary (the default)' },
  { name: '--color-secondary', probe: 'bg-secondary', usage: 'text-secondary' },
  { name: '--color-tertiary', probe: 'bg-tertiary', usage: 'text-tertiary' },
  { name: '--color-muted', probe: 'bg-muted', usage: 'text-muted' },
  { name: '--color-placeholder', probe: 'bg-placeholder', usage: 'placeholder' },
  { name: '--color-primary-reverse', probe: 'bg-primary-reverse', usage: 'text-primary-reverse' },
  { name: '--color-link', probe: 'bg-link', usage: 'text-link' },
];

export const STATUS: Swatch[] = [
  {
    name: '--color-destructive',
    probe: 'bg-destructive',
    usage: 'text-destructive, border-destructive',
  },
  {
    name: '--color-destructive-fill',
    probe: 'bg-destructive-fill',
    usage: 'bg-destructive-fill (under white text)',
  },
  {
    name: '--color-destructive-fill-pressed',
    probe: 'bg-destructive-fill-pressed',
    usage: 'active:bg-destructive-fill-pressed',
  },
  { name: '--color-success', probe: 'bg-success', usage: 'text-success' },
];

export const LINES: Swatch[] = [
  { name: '--color-border', probe: 'bg-border', usage: 'border, divide-y' },
  { name: '--color-edge', probe: 'bg-edge', usage: 'ring-1 ring-edge' },
  { name: '--color-edge-strong', probe: 'bg-edge-strong', usage: 'hover:ring-edge-strong' },
];

export const ACCENT: Swatch[] = [
  { name: '--color-accent', probe: 'bg-accent', usage: 'bg-accent' },
  { name: '--color-accent-text', probe: 'bg-accent-text', usage: 'text-accent-text' },
  { name: 'accent / 80%', probe: 'bg-accent/80', usage: 'active:bg-accent/80 (Button accent)' },
  { name: 'accent / 40%', probe: 'bg-accent/40', usage: 'focus-visible:ring-accent/40' },
  { name: '--color-accent-badge', probe: 'bg-accent-badge', usage: 'bg-accent-badge' },
  { name: '--color-accent-hover', probe: 'bg-accent-hover', usage: 'bg-accent-hover' },
  { name: '--color-accent-ring', probe: 'bg-accent-ring', usage: 'ring-accent-ring' },
  { name: '--color-accent-dark', probe: 'bg-accent-dark', usage: 'ring-accent-dark' },
  { name: '--color-on-accent', probe: 'bg-on-accent', usage: 'text-on-accent' },
];

/** The canvas's colors (index.css), as the workflow canvas reads them. */
export const CANVAS: Swatch[] = [
  { name: '--color-canvas', probe: 'bg-canvas', usage: 'canvas background' },
  { name: '--color-canvas-edge', probe: 'bg-canvas-edge', usage: 'connector line, node border' },
  { name: '--color-grid', probe: 'bg-grid', usage: 'dot grid' },
  { name: '--color-icon-trigger', probe: 'bg-icon-trigger', usage: 'trigger nodes' },
  { name: '--color-icon-message', probe: 'bg-icon-message', usage: 'message nodes' },
  { name: '--color-icon-delay', probe: 'bg-icon-delay', usage: 'delay nodes' },
  { name: '--color-icon-control', probe: 'bg-icon-control', usage: 'branch / control nodes' },
  { name: '--color-icon-data', probe: 'bg-icon-data', usage: 'data nodes' },
  { name: '--color-icon-exit', probe: 'bg-icon-exit', usage: 'exit nodes' },
];

/** The chart ramp, which inverts between themes. */
export const CHART: Swatch[] = [
  { name: '--color-chart-1', probe: 'bg-chart-1', usage: 'series 1' },
  { name: '--color-chart-2', probe: 'bg-chart-2', usage: 'series 2' },
  { name: '--color-chart-3', probe: 'bg-chart-3', usage: 'series 3' },
  { name: '--color-chart-4', probe: 'bg-chart-4', usage: 'series 4 (strongest)' },
];

export interface ContrastPair {
  label: string;
  /** The text color, as a background class (measured). */
  fg: string;
  /** The layers under it, bottom first, as background classes (composited). */
  bg: string[];
  /** The live sample: the real classes. */
  sample: string;
  where: string;
  /** 4.5 for body text, 3 for large text and non-text edges. */
  min: number;
}

export const CONTRAST_PAIRS: ContrastPair[] = [
  {
    label: 'Primary text on page',
    fg: 'bg-primary',
    bg: [PAGE],
    sample: `${PAGE} text-primary`,
    where: 'everywhere',
    min: 4.5,
  },
  {
    label: 'Secondary text on card',
    fg: 'bg-secondary',
    bg: [PAGE, 'bg-card'],
    sample: 'bg-card text-secondary',
    where: 'card summaries, table cells',
    min: 4.5,
  },
  {
    label: 'Muted text on card',
    fg: 'bg-muted',
    bg: [PAGE, 'bg-card'],
    sample: 'bg-card text-muted',
    where: 'hints, table heads',
    min: 4.5,
  },
  {
    label: 'Secondary text on hover',
    fg: 'bg-secondary',
    bg: [PAGE, 'bg-card', 'bg-hover'],
    sample: 'bg-hover text-secondary',
    where: 'list row under the pointer',
    min: 4.5,
  },
  {
    label: 'Placeholder in a field',
    fg: 'bg-placeholder',
    bg: [PAGE, 'bg-textfield'],
    sample: 'bg-textfield text-placeholder',
    where: 'inputs, search',
    min: 4.5,
  },
  {
    label: 'Link / accent text on card',
    fg: 'bg-accent-text',
    bg: [PAGE, 'bg-card'],
    sample: 'bg-card text-accent-text',
    where: 'links, the current item',
    min: 4.5,
  },
  {
    label: 'Accent text on accent badge',
    fg: 'bg-accent-text',
    bg: [PAGE, 'bg-accent-badge'],
    sample: 'bg-accent-badge text-accent-text',
    where: 'badges, soft buttons',
    min: 4.5,
  },
  {
    label: 'Text on accent',
    fg: 'bg-on-accent',
    bg: [PAGE, 'bg-accent'],
    sample: 'bg-accent text-on-accent',
    where: 'Button accent',
    min: 4.5,
  },
  {
    label: 'Reverse text on primary',
    fg: 'bg-primary-reverse',
    bg: [PAGE, 'bg-primary'],
    sample: 'bg-primary text-primary-reverse',
    where: 'inverted pills',
    min: 4.5,
  },
  {
    label: 'Destructive text on card',
    fg: 'bg-destructive',
    bg: [PAGE, 'bg-card'],
    sample: 'bg-card text-destructive',
    where: 'errors, Menu danger rows',
    min: 4.5,
  },
  {
    label: 'Edge ring against page (non-text)',
    fg: 'bg-edge',
    bg: [PAGE],
    sample: `${PAGE} ring-1 ring-edge`,
    where: 'card and control outlines',
    min: 3,
  },
];

/* --------------------------------- Typography --------------------------------- */

/** The type scale in index.css. Sizes and line heights are read from each sample's computed style. */
export const TYPE_SCALE: { cls: string; fluid?: string }[] = [
  { cls: 'text-xs' },
  { cls: 'text-sm' },
  { cls: 'text-md' },
  { cls: 'text-lg' },
  { cls: 'text-xl' },
  { cls: 'text-2xl' },
  { cls: 'text-3xl' },
  { cls: 'text-4xl' },
];

export const WEIGHTS = [200, 300, 400, 500, 600, 700, 800] as const;

export type Weight = (typeof WEIGHTS)[number];

/** Headings as the studio writes them, role by role. */
export const TYPE_ROLES = [
  { role: 'Page heading', cls: 'text-lg font-semibold', file: 'app/routes/home.tsx' },
  { role: 'Modal title', cls: 'text-lg font-semibold', file: 'components/modal/index.tsx' },
  {
    role: 'Card heading',
    cls: 'text-sm font-semibold',
    file: 'app/routes/metrics.tsx, segment-overview.tsx',
  },
  {
    role: 'Settings section heading',
    cls: 'text-sm font-medium',
    file: 'app/routes/settings.tsx, components/email-defaults.tsx',
  },
  { role: 'Metric value', cls: 'text-2xl font-semibold tabular-nums', file: 'metric-card.tsx' },
  { role: 'Hint under a heading', cls: 'text-xs text-muted', file: 'app/routes/settings.tsx' },
] as const;

/* -------------------------------- Grid --------------------------------- */

/** The grid standard (shared with Sendwend): one row per design width. */
export const GRID_SPEC = [
  { name: 'Mobile', frame: 390, from: 0, columns: 4, gutter: 16, margin: 16 },
  { name: 'Tablet', frame: 768, from: 768, columns: 8, gutter: 24, margin: 24 },
  { name: 'Laptop', frame: 1024, from: 1024, columns: 12, gutter: 24, margin: 24 },
  { name: 'Desktop', frame: 1440, from: 1440, columns: 12, gutter: 24, margin: 80 },
  { name: 'Wide', frame: 1920, from: 1920, columns: 12, gutter: 24, margin: 80 },
] as const;

export const GRID_CONTENT = 1280;

/* ------------------------- Spacing, radius, elevation ------------------------- */

/** The spacing steps in use, in Tailwind units (1 = 0.25rem = 4px). */
export const SPACING_STEPS = [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 12, 16];

export const RADII = [
  { cls: 'rounded-md', px: 6, where: 'Button xs, segmented tabs, small chips' },
  { cls: 'rounded-lg', px: 8, where: 'Button sm, icon buttons, menu rows, the tab track' },
  { cls: 'rounded-xl', px: 12, where: 'Button and fields md / lg, popovers' },
  { cls: 'rounded-2xl', px: 16, where: 'cards, list cards, metric cards, settings sections' },
  { cls: 'rounded-3xl', px: 24, where: 'device frames in previews' },
  { cls: 'rounded-full', px: 9999, where: 'avatars, status dots, pills' },
] as const;

export const SHADOWS = [
  { cls: 'shadow-2xs', where: 'hairline lift' },
  { cls: 'shadow-xs', where: 'controls: segmented tab, outline button' },
  { cls: 'shadow-sm', where: 'the active router tab' },
  { cls: 'shadow-md', where: 'canvas node hover' },
  { cls: 'shadow-lg', where: 'menus, dropdowns, popovers, toasts' },
  { cls: 'shadow-xl', where: 'drawers (and this one)' },
  { cls: 'shadow-2xl', where: 'modals' },
] as const;

/* ----------------------------------- Motion ---------------------------------- */

export const DURATIONS = [
  { cls: 'duration-100', ms: 100, where: 'press and field feedback: Button, Input, Select' },
  { cls: 'transition (no duration)', ms: 150, where: 'hover colors: nav items, rows, icons' },
  { cls: 'duration-200', ms: 200, where: 'small movement: menus, dropdowns, the switch thumb' },
  { cls: 'duration-300', ms: 300, where: 'surfaces coming and going: modal, drawers' },
] as const;

export const EASINGS = [
  { cls: 'ease-in-out', where: 'moving between two resting states: switches, collapses' },
  { cls: 'ease-out', where: 'entering: modal and drawers fade in fast and settle' },
] as const;

/* ----------------------------------- Icons ----------------------------------- */

/** Icon size by the text it sits beside: about the text's line height minus 4px. */
export const ICON_SIZES = [
  { text: 'text-xs', px: 12, where: 'badges, footnotes' },
  { text: 'text-sm', px: 16, where: 'buttons, menu rows, nav items, list icons' },
  { text: 'text-md', px: 18, where: 'list rows, settings rows' },
  { text: 'text-lg', px: 20, where: 'section headings, standalone icon buttons' },
] as const;

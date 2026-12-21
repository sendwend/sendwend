import { type ReactNode, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Avatar } from '../../components/avatar';
import { Button, type Size } from '../../components/button';
import { TEMPLATE_ICON } from '../../components/channel-icon';
import { DateRangePicker, lastDays } from '../../components/date-range';
import { DiscordPreview } from '../../components/discord-preview';
import { EmailList } from '../../components/email-list';
import { EmptyState } from '../../components/empty-state';
import { Flag } from '../../components/flag';
import { SPOTS } from '../../components/illustration/spots';
import { Input } from '../../components/input';
import { SearchInput } from '../../components/input/search-input';
import { Logo, Mark, Wordmark } from '../../components/logo';
import { Menu } from '../../components/menu';
import { MetricCard } from '../../components/metric-card';
import { Modal, ModalTitle } from '../../components/modal';
import { PushPreview } from '../../components/push-preview';
import { SegmentList, type SegmentListItem } from '../../components/segment-list';
import { Select } from '../../components/select';
import { SeriesChart } from '../../components/series-chart';
import { SlackPreview } from '../../components/slack-preview';
import { Sparkline } from '../../components/sparkline';
import { Switch } from '../../components/switch';
import { TabList } from '../../components/tabs/tab-list';
import { Textarea } from '../../components/textarea';
import { WorkflowCanvas } from '../../components/workflow-canvas';
import { WorkflowList } from '../../components/workflow-list';
import type { ResolvedStudioConfig, SegmentReport, WorkflowReport } from '../../config';
import { useTheme } from '../integrations/theme/root-provider';
import { collectSegments } from '../routes/segments';
import { TemplateCards, templateItems } from '../template-cards';
import { Conditions } from './conditions';
import { CopyDark } from './state';

/*
 * Every page of the studio's design system, as in Sendwend: one per piece of the studio,
 * each rendering the real component. Lists and the canvas take the project's own data (the
 * workflows the studio was started with, and its reports when a stats source is configured).
 */

export const AREAS = [
  'Brand',
  'Controls',
  'Data',
  'Lists',
  'Canvas',
  'Messages',
  'Illustrations',
] as const;

export type Area = (typeof AREAS)[number];

/**
 * How the sample is laid out:
 * - `page`: a page's content column (max-w-7xl, px-4 sm:px-6);
 * - `half`: two columns from lg;
 * - `article`: a max-w-3xl column;
 * - `bleed`: the full width.
 */
type Frame = 'page' | 'half' | 'article' | 'bleed';

/** What the samples are drawn from: the project's config, and its reports when there are any. */
export interface Samples {
  config: ResolvedStudioConfig;
  reports: WorkflowReport[] | undefined;
  segmentReports: SegmentReport[] | undefined;
}

export interface Entry {
  slug: string;
  title: string;
  area: Area;
  summary: string;
  files: string[];
  usedIn: string;
  frame: Frame;
  render: (samples: Samples) => ReactNode;
}

const C = 'packages/studio/src/components';

/* ---------------------------------- Brand ----------------------------------- */

const BRAND_SIZES = [16, 24, 32] as const;

/** The three logo files at three heights; they take the text color, so they turn with the theme. */
function BrandKit() {
  const versions = [
    { title: 'Logo · logo.svg', ratio: 144 / 28, render: Logo },
    { title: 'Mark · icon.svg', ratio: 1, render: Mark },
    { title: 'Wordmark · wordmark.svg', ratio: 112 / 18, render: Wordmark },
  ];
  return (
    <div className="space-y-8">
      {versions.map(({ title, ratio, render: Version }) => (
        <Specimen key={title} title={title}>
          <div className="flex flex-wrap items-end gap-8">
            {BRAND_SIZES.map((height) => (
              <div key={height} className="flex flex-col items-start gap-2">
                <Version style={{ height, width: height * ratio }} />
                <span className="font-mono text-xs text-secondary">{height}px</span>
              </div>
            ))}
          </div>
        </Specimen>
      ))}
    </div>
  );
}

/* --------------------------------- Controls --------------------------------- */

function Specimen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-3 text-xs font-medium text-secondary uppercase">{title}</div>
      {children}
    </div>
  );
}

const VARIANTS = ['default', 'accent', 'soft', 'outline', 'destructive', 'text'] as const;
const SIZES: Size[] = ['xs', 'sm', 'md', 'lg', 'xl'];

function Buttons() {
  return (
    <div className="space-y-8">
      {VARIANTS.map((variant) => (
        <Specimen key={variant} title={variant}>
          <div className="flex flex-wrap items-center gap-3">
            {SIZES.map((size) => (
              <Button key={size} variant={variant} size={size}>
                Run workflow
              </Button>
            ))}
            <Button variant={variant} size="md" disabled>
              Disabled
            </Button>
          </div>
        </Specimen>
      ))}
    </div>
  );
}

const CHANNELS = [
  { value: 'email', label: 'Email', icon: TEMPLATE_ICON.email },
  { value: 'push', label: 'Push', icon: TEMPLATE_ICON.push },
  { value: 'slack', label: 'Slack', icon: TEMPLATE_ICON.slack },
];

function Fields() {
  const [channel, setChannel] = useState('email');
  const [period, setPeriod] = useState('week');
  /* The menus open inside the sample, so they take its theme and not the page's. */
  const [sample, setSample] = useState<HTMLElement | null>(null);
  return (
    <div ref={setSample} className="grid max-w-3xl grid-cols-1 gap-8 sm:grid-cols-2">
      <Specimen title="Input">
        <div className="space-y-3">
          {SIZES.map((size) => (
            <Input key={size} size={size} placeholder={`Workflow name (${size})`} />
          ))}
          <Input placeholder="Disabled" disabled />
        </div>
      </Specimen>
      <div className="space-y-8">
        <Specimen title="Search">
          <SearchInput placeholder="Search workflows" />
        </Specimen>
        <Specimen title="Select">
          <Select
            portalRoot={sample}
            value={period}
            onChange={setPeriod}
            options={[
              { value: 'day', label: 'Daily' },
              { value: 'week', label: 'Weekly' },
              { value: 'month', label: 'Monthly' },
            ]}
          />
        </Specimen>
        <Specimen title="Select, small, with icons">
          <Select
            size="sm"
            portalRoot={sample}
            value={channel}
            options={CHANNELS}
            onChange={setChannel}
          />
        </Specimen>
        <Specimen title="Textarea">
          <Textarea placeholder="Describe the workflow" rows={3} />
        </Specimen>
      </div>
    </div>
  );
}

type View = 'canvas' | 'metrics' | 'settings';
const VIEWS = [
  { value: 'canvas', label: 'Canvas' },
  { value: 'metrics', label: 'Metrics' },
  { value: 'settings', label: 'Settings' },
] as const;

function SelectionControls() {
  const id = useId();
  const [on, setOn] = useState(true);
  const [accentOn, setAccentOn] = useState(true);
  const [view, setView] = useState<View>('canvas');
  return (
    <div className="space-y-8">
      <Specimen title="Switch">
        <div className="flex items-center gap-6 text-sm">
          <label className="flex items-center gap-2">
            <Switch checked={on} onChange={setOn} /> default
          </label>
          <label className="flex items-center gap-2">
            <Switch variant="accent" checked={accentOn} onChange={setAccentOn} /> accent
          </label>
        </div>
      </Specimen>
      {(['underline', 'segmented', 'pill'] as const).map((variant) => (
        <Specimen key={variant} title={`Tabs · ${variant}`}>
          <div className="flex flex-wrap items-center gap-6">
            {(['sm', 'md'] as const).map((size) => (
              <TabList
                key={size}
                id={`${id}-${variant}-${size}`}
                items={VIEWS}
                value={view}
                variant={variant}
                size={size}
                panel={false}
                label="View"
                onChange={setView}
              />
            ))}
          </div>
        </Specimen>
      ))}
    </div>
  );
}

function Overlays() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-start gap-8">
      <Specimen title="Menu">
        <Menu
          aria-label="Workflow actions"
          items={[
            { key: 'open', label: 'Open canvas', onSelect: () => {} },
            { key: 'copy', label: 'Copy key', onSelect: () => {} },
            { key: 'delete', label: 'Delete', danger: true, onSelect: () => {} },
          ]}
        />
      </Specimen>
      <Specimen title="Modal">
        <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
          Open modal
        </Button>
        <Modal visible={open} onCancel={() => setOpen(false)}>
          <ModalTitle>Pause this workflow?</ModalTitle>
          <p className="mt-2 text-sm text-secondary">
            People already in it stay where they are; nobody new enters until you resume it.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="secondary" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="accent" size="sm" onClick={() => setOpen(false)}>
              Pause
            </Button>
          </div>
        </Modal>
      </Specimen>
      <Specimen title="Toast">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => toast.success('Workflow saved')}>
            Success
          </Button>
          <Button size="sm" variant="outline" onClick={() => toast.error('Could not reach stats')}>
            Error
          </Button>
          <Button size="sm" variant="outline" onClick={() => toast('Copied to clipboard')}>
            Neutral
          </Button>
        </div>
      </Specimen>
    </div>
  );
}

function Navigation() {
  const [range, setRange] = useState(() => lastDays(30));
  return (
    <div className="space-y-8">
      <Specimen title="Date range">
        <DateRangePicker value={range} onChange={setRange} />
      </Specimen>
      <Specimen title="Avatar">
        <div className="flex items-center gap-3">
          <Avatar picture={undefined} label="Ada Lovelace" />
          <Avatar picture={undefined} label="grace@example.com" size="sm" />
        </div>
      </Specimen>
      <Specimen title="Flag">
        <div className="flex items-center gap-3">
          {['US', 'JP', 'DE', 'BR', 'CN'].map((code) => (
            <Flag key={code} code={code} className="h-4 w-6 rounded-sm" />
          ))}
        </div>
      </Specimen>
    </div>
  );
}

/* ----------------------------------- Data ----------------------------------- */

/** A smooth, slightly noisy series, the same every render. */
function series(length: number, start: number, growth: number, seed: number) {
  return Array.from({ length }, (_, index) => {
    const noise = Math.sin(index * 1.7 + seed) * 0.06 + Math.cos(index * 0.6 + seed * 2) * 0.04;
    return Math.round(start * (1 + growth * (index / length)) * (1 + noise));
  });
}

const DAYS = Array.from({ length: 14 }, (_, index) => {
  const date = new Date(Date.UTC(2026, 11, 1 + index));
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
});

function MetricCards() {
  const delivered = series(14, 8200, 0.18, 1);
  const opened = series(14, 4100, 0.25, 2);
  const clicked = series(14, 900, -0.1, 3);
  const count = (value: number) => value.toLocaleString('en-US');
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <MetricCard
        label="Delivered"
        value={count(delivered.at(-1) ?? 0)}
        delta={{ text: '+12.4% vs previous', trend: 'up' }}
        dates={DAYS}
        series={[
          { label: 'Delivered', values: delivered },
          { label: 'Email', values: delivered.map((value) => Math.round(value * 0.7)) },
        ]}
        format={count}
      />
      <MetricCard
        label="Opened"
        value={count(opened.at(-1) ?? 0)}
        delta={{ text: '+3.1% vs previous', trend: 'up' }}
        dates={DAYS}
        series={[{ label: 'Opened', values: opened }]}
        format={count}
      />
      <MetricCard
        label="Clicked"
        value={count(clicked.at(-1) ?? 0)}
        delta={{ text: '−6.0% vs previous', trend: 'down' }}
        dates={DAYS}
        series={[{ label: 'Clicked', values: clicked }]}
        format={count}
      />
    </div>
  );
}

function Charts() {
  const entered = series(14, 1200, 0.4, 4);
  return (
    <div className="space-y-8">
      <Specimen title="Series chart">
        <div className="rounded-2xl border border-transparent bg-card p-4 ring-1 ring-edge">
          <SeriesChart values={entered} labels={DAYS} ariaLabel="Entered over the last 14 days" />
        </div>
      </Specimen>
      <Specimen title="Sparkline">
        <div className="flex flex-wrap items-center gap-6">
          {[1, 2, 3, 4].map((seed) => (
            <Sparkline key={seed} values={series(20, 100, seed % 2 === 0 ? -0.3 : 0.5, seed)} />
          ))}
        </div>
      </Specimen>
    </div>
  );
}

/* ----------------------------------- Lists ---------------------------------- */

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-muted">
      {children}
    </div>
  );
}

function Workflows({ samples }: { samples: Samples }) {
  const items = useMemo(
    () => Object.entries(samples.config.workflows).map(([key, ir]) => ({ key, ir })),
    [samples.config]
  );
  if (items.length === 0) return <Empty>This project has no workflows.</Empty>;
  return (
    <WorkflowList
      items={items}
      {...(samples.reports !== undefined ? { reports: samples.reports } : {})}
      onOpen={() => {}}
    />
  );
}

function Segments({ samples }: { samples: Samples }) {
  const items = useMemo(() => {
    const { config } = samples;
    const declared = new Map(config.segments.map((segment) => [segment.id, segment]));
    return collectSegments(Object.values(config.workflows), config.segments).map((ref) => {
      const found = declared.get(ref.id);
      const item: SegmentListItem = { id: ref.id, usedBy: ref.usedBy };
      if (found !== undefined) item.definition = found.condition;
      if (found?.meta?.name !== undefined) item.label = found.meta.name;
      if (found?.meta?.description !== undefined) item.description = found.meta.description;
      return item;
    });
  }, [samples]);
  if (items.length === 0) return <Empty>This project has no segments.</Empty>;
  return (
    <SegmentList
      items={items}
      {...(samples.segmentReports !== undefined ? { reports: samples.segmentReports } : {})}
      onOpen={() => {}}
    />
  );
}

function Templates({ samples, cards = false }: { samples: Samples; cards?: boolean }) {
  const { resolved } = useTheme();
  const items = useMemo(() => templateItems(samples.config), [samples]);
  if (items.length === 0) return <Empty>This project has no templates.</Empty>;
  if (cards) {
    return (
      <TemplateCards items={items} config={samples.config} scheme={resolved} onOpen={() => {}} />
    );
  }
  return <EmailList items={items} onOpen={() => {}} />;
}

/* ---------------------------------- Canvas ---------------------------------- */

function Canvas({ samples }: { samples: Samples }) {
  const [selected, setSelected] = useState<string | undefined>();
  const first = Object.values(samples.config.workflows).at(0);
  return (
    <CopyDark.Consumer>
      {(dark) =>
        first === undefined ? (
          <Empty>This project has no workflows.</Empty>
        ) : (
          <div className="h-[560px] overflow-hidden rounded-2xl border border-transparent ring-1 ring-edge">
            <WorkflowCanvas
              ir={first}
              colorMode={dark ? 'dark' : 'light'}
              selectedId={selected}
              onSelectNode={setSelected}
            />
          </div>
        )
      }
    </CopyDark.Consumer>
  );
}

/* --------------------------------- Messages --------------------------------- */

function Previews({ samples }: { samples: Samples }) {
  const appName = samples.config.title ?? 'Sendwend';
  return (
    <CopyDark.Consumer>
      {(dark) => {
        const scheme = dark ? 'dark' : 'light';
        return (
          <div className="flex flex-wrap items-start gap-8">
            <Specimen title="Push">
              <PushPreview
                appName={appName}
                title="Your trial ends in 3 days"
                body="Pick a plan to keep your workflows running."
                scheme={scheme}
                zoom={1}
              />
            </Specimen>
            <div className="min-w-80 flex-1 space-y-8">
              <Specimen title="Slack">
                <SlackPreview
                  appName={appName}
                  scheme={scheme}
                  zoom={1}
                  message={{
                    text: '*New signup* — Ada Lovelace (ada@example.com) started a trial on the Team plan.',
                  }}
                />
              </Specimen>
              <Specimen title="Discord">
                <DiscordPreview
                  appName={appName}
                  scheme={scheme}
                  zoom={1}
                  message={{
                    content: 'Weekly digest is out.',
                    embeds: [
                      {
                        title: '12,480 people entered Onboarding',
                        description: '42% converted, up 3.1 points on last week.',
                        color: 0x0284c7,
                      },
                    ],
                  }}
                />
              </Specimen>
            </div>
          </div>
        );
      }}
    </CopyDark.Consumer>
  );
}

/* ------------------------------- Illustrations ------------------------------ */

/** Where each spot goes: the kind of empty it says. */
const SPOT_USE: Record<keyof typeof SPOTS, string> = {
  NotConnected: 'A view whose stats function is not in workflow.stats.ts',
  NoPeople: 'People, when the source returns no one: with how to import them',
  FirstWorkflow: 'A new project: no workflows yet',
  NoResults: 'A search or a filter that matches nothing',
  LoadFailed: 'A whole page whose stats could not be loaded',
  NotFound: 'A person, segment, workflow, template or page that is not there',
  NoTemplates: 'A new project: no templates yet',
  NoSegments: 'A new project: no segments yet',
};

function Spots() {
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {Object.entries(SPOTS).map(([name, Art]) => (
        <li
          key={name}
          className="rounded-2xl border border-transparent bg-card p-5 ring-1 ring-edge"
        >
          <Art className="mx-auto max-w-64" />
          <div className="mt-3 font-mono text-xs">{name}</div>
          <div className="text-xs text-secondary">{SPOT_USE[name as keyof typeof SPOTS]}</div>
        </li>
      ))}
    </ul>
  );
}

function EmptyStates() {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <EmptyState
        art={<SPOTS.NoResults />}
        title="No workflows match “welcome”"
        actions={<Button variant="outline">Clear search</Button>}
      >
        Check the spelling, or search for something shorter.
      </EmptyState>
      <EmptyState
        art={<SPOTS.NotFound />}
        title="No segment with id vip"
        actions={<Button variant="outline">Back to Segments</Button>}
      >
        It is not in workflow.config.ts and no workflow uses it.
      </EmptyState>
      <EmptyState
        art={<SPOTS.LoadFailed />}
        title="Could not load people"
        actions={<Button variant="outline">Try again</Button>}
      >
        connect ECONNREFUSED 127.0.0.1:5432
      </EmptyState>
      <EmptyState title="Without a picture" actions={<Button variant="outline">An action</Button>}>
        Where the page is small, the card goes without one.
      </EmptyState>
    </div>
  );
}

/* ---------------------------------- Entries --------------------------------- */

export const ENTRIES: Entry[] = [
  {
    slug: 'brand',
    title: 'Brand',
    area: 'Brand',
    summary: "Sendwend's logo in its three versions, the SVG files Sendwend serves.",
    files: [
      'packages/studio/src/app/assets/brand/logo.svg',
      'packages/studio/src/app/assets/brand/icon.svg',
      'packages/studio/src/app/assets/brand/wordmark.svg',
      `${C}/logo.tsx`,
    ],
    usedIn: 'the sidebar and its drawer, the favicon, the example emails',
    frame: 'page',
    render: () => <BrandKit />,
  },
  {
    slug: 'buttons',
    title: 'Buttons',
    area: 'Controls',
    summary: 'Every variant at every size, and disabled. The accent variant follows the accent.',
    files: [`${C}/button/index.tsx`],
    usedIn: 'every page: page actions, settings, modals',
    frame: 'page',
    render: () => <Buttons />,
  },
  {
    slug: 'fields',
    title: 'Fields',
    area: 'Controls',
    summary: 'Input at each size, search, select and textarea.',
    files: [
      `${C}/input/index.tsx`,
      `${C}/input/search-input.tsx`,
      `${C}/select/index.tsx`,
      `${C}/textarea/index.tsx`,
    ],
    usedIn: 'list searches, metric controls, template previews',
    frame: 'page',
    render: () => <Fields />,
  },
  {
    slug: 'selection',
    title: 'Switch and tabs',
    area: 'Controls',
    summary: "Sendwend's Switch and Tabs (underline, segmented, pill), ported to the studio.",
    files: [`${C}/switch/index.tsx`, `${C}/tabs/tab-list.tsx`],
    usedIn: 'the Foundations drawer; to replace one-off toggles',
    frame: 'page',
    render: () => <SelectionControls />,
  },
  {
    slug: 'conditions',
    title: 'Conditions',
    area: 'Data',
    summary: 'A segment’s definition in words: a line to each condition, and all on one line.',
    files: [`${C}/condition.tsx`],
    usedIn: 'a segment’s page, the segment list',
    frame: 'page',
    render: () => <Conditions />,
  },
  {
    slug: 'overlays',
    title: 'Menu, modal and toast',
    area: 'Controls',
    summary: 'Floating layers: the row menu, the modal dialog and the toasts.',
    files: [`${C}/menu/index.tsx`, `${C}/modal/index.tsx`, 'app/integrations/toast'],
    usedIn: 'workflow and segment rows, confirmations, query errors',
    frame: 'page',
    render: () => <Overlays />,
  },
  {
    slug: 'navigation',
    title: 'Date range, avatar, flag',
    area: 'Controls',
    summary: 'The metrics date picker, and profile identity.',
    files: [`${C}/date-range.tsx`, `${C}/avatar.tsx`, `${C}/flag.tsx`],
    usedIn: 'metrics, the profile drawer and segment tables',
    frame: 'page',
    render: () => <Navigation />,
  },
  {
    slug: 'metric-cards',
    title: 'Metric cards',
    area: 'Data',
    summary: 'A value, its change and its series, with the hover readout.',
    files: [`${C}/metric-card.tsx`],
    usedIn: 'a workflow’s Metrics tab',
    frame: 'page',
    render: () => <MetricCards />,
  },
  {
    slug: 'charts',
    title: 'Charts',
    area: 'Data',
    summary: 'The series chart and the row sparkline.',
    files: [`${C}/series-chart.tsx`, `${C}/sparkline.tsx`],
    usedIn: 'segment overview, segment rows',
    frame: 'page',
    render: () => <Charts />,
  },
  {
    slug: 'workflow-list',
    title: 'Workflow list',
    area: 'Lists',
    summary: 'This project’s workflows, with their reports when stats are configured.',
    files: [`${C}/workflow-list.tsx`],
    usedIn: '/workflows',
    frame: 'page',
    render: (samples) => <Workflows samples={samples} />,
  },
  {
    slug: 'segment-list',
    title: 'Segment list',
    area: 'Lists',
    summary: 'This project’s segments and who uses them.',
    files: [`${C}/segment-list.tsx`],
    usedIn: '/segments',
    frame: 'page',
    render: (samples) => <Segments samples={samples} />,
  },
  {
    slug: 'template-list',
    title: 'Template list',
    area: 'Lists',
    summary: 'Every template the workflows reference, by channel.',
    files: [`${C}/email-list.tsx`],
    usedIn: '/templates',
    frame: 'page',
    render: (samples) => <Templates samples={samples} />,
  },
  {
    slug: 'template-cards',
    title: 'Template cards',
    area: 'Lists',
    summary: 'The same templates, each as the message it sends.',
    files: ['packages/studio/src/app/template-cards.tsx'],
    usedIn: '/templates, the grid view',
    frame: 'page',
    render: (samples) => <Templates samples={samples} cards />,
  },
  {
    slug: 'workflow-canvas',
    title: 'Workflow canvas',
    area: 'Canvas',
    summary: 'The first workflow of this project, laid out as on its Canvas tab.',
    files: [`${C}/workflow-canvas.tsx`, `${C}/layout.ts`],
    usedIn: 'a workflow’s Canvas tab',
    frame: 'page',
    render: (samples) => <Canvas samples={samples} />,
  },
  {
    slug: 'message-previews',
    title: 'Message previews',
    area: 'Messages',
    summary: 'Push, Slack and Discord previews in the theme being viewed.',
    files: [`${C}/push-preview.tsx`, `${C}/slack-preview.tsx`, `${C}/discord-preview.tsx`],
    usedIn: '/templates and the node inspector',
    frame: 'page',
    render: (samples) => <Previews samples={samples} />,
  },
  {
    slug: 'illustrations',
    title: 'Spot illustrations',
    area: 'Illustrations',
    summary:
      'Isometric line drawings for empty states, one per kind of empty. They take the text and card colors, so they turn with the theme.',
    files: [`${C}/illustration/spots.tsx`, `${C}/illustration/iso.tsx`],
    usedIn: 'empty states that fill a page or a panel, never a table',
    frame: 'page',
    render: () => <Spots />,
  },
  {
    slug: 'empty-states',
    title: 'Empty states',
    area: 'Illustrations',
    summary: 'A card with a picture, what is empty and the way out. One action, two at most.',
    files: [`${C}/empty-state.tsx`],
    usedIn: 'pages and panels with nothing to show',
    frame: 'page',
    render: () => <EmptyStates />,
  },
];

export const entryOf = (slug: string | undefined) => ENTRIES.find((entry) => entry.slug === slug);

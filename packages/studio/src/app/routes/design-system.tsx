import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, createRoute, notFound } from '@tanstack/react-router';
import { useState } from 'react';
import { cn } from '../../utils/cn';
import { AREAS, ENTRIES, type Entry, type Samples, entryOf } from '../design-system/catalog';
import { FoundationsDrawer } from '../design-system/drawer';
import {
  type Accent,
  DesignSystemContext,
  type DrawerTab,
  type Mode,
  Theme,
  useDesignSystem,
  useLightRoot,
} from '../design-system/state';
import { PageHeader } from '../page-header';
import { Route as rootRoute } from './__root';

/**
 * The design system, ported from Sendwend's: an index
 * of the studio's pieces, a page per piece that renders the real component with the project's
 * own data, and a drawer of foundations (theme, accent, color, type, spacing, motion, icons,
 * grid) open beside any of them. The theme, accent, grid and drawer live in this layout route,
 * so they stay as set while moving between pages. Not in the nav: open /design-system.
 */
function Layout() {
  const [mode, setMode] = useState<Mode>('both');
  const [accent, setAccent] = useState<Accent | null>(null);
  const [grid, setGrid] = useState(false);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<DrawerTab>('color');
  useLightRoot();

  return (
    <DesignSystemContext
      value={{ mode, accent, grid, open, tab, setMode, setAccent, setGrid, setOpen, setTab }}
    >
      <div className={cn('flex-1 bg-page text-primary', mode === 'dark' && 'dark')}>
        <Outlet />
      </div>
      <FoundationsDrawer />
    </DesignSystemContext>
  );
}

/** The guide: a card per piece of the studio, each opening the page that renders it alone. */
function Index() {
  return (
    <div className="flex-1">
      <PageHeader
        title="Design system"
        description="Each card opens one piece of the studio on its own page, rendered by the real component with this project's data. Foundations (theme, accent, color, type, spacing, motion, icons and the grid) are behind the button at the bottom right, on every page here."
      />
      <div className="max-w-7xl space-y-12 px-6 pb-24">
        {AREAS.map((area) => (
          <section key={area} aria-labelledby={`area-${area}`} className="pt-2">
            <h2 id={`area-${area}`} className="text-xl font-semibold">
              {area}
            </h2>
            <ul className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {ENTRIES.filter((entry) => entry.area === area).map((entry) => (
                <li key={entry.slug}>
                  <Link
                    to="/design-system/$slug"
                    params={{ slug: entry.slug }}
                    className="flex h-full flex-col rounded-2xl border border-transparent bg-card p-5 ring-1 ring-edge transition hover:ring-edge-strong"
                  >
                    <span className="font-semibold">{entry.title}</span>
                    <span className="mt-1 flex-1 text-sm text-secondary">{entry.summary}</span>
                    <code className="mt-4 truncate font-mono text-xs text-secondary">
                      {entry.files[0]?.replace(/^packages\/studio\/src\//, '')}
                    </code>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

const FRAME: Record<Entry['frame'], string> = {
  page: 'max-w-7xl px-4 py-12 sm:px-6',
  half: 'grid max-w-7xl grid-cols-1 gap-5 px-4 py-12 sm:px-6 lg:grid-cols-2',
  article: 'max-w-3xl px-4 py-12 sm:px-6',
  bleed: 'py-12',
};

/** The project's own data, read the way the list pages read it (same query keys, so cached). */
function useSamples(): Samples {
  const { config } = designSystemRoute.useRouteContext();
  const { data: reports } = useQuery({
    queryKey: ['reports'],
    queryFn: async () => (await config.stats?.reports?.()) ?? [],
    enabled: config.stats?.reports !== undefined,
  });
  const { data: segmentReports } = useQuery({
    queryKey: ['segment-reports'],
    queryFn: async () => (await config.stats?.segments?.()) ?? [],
    enabled: config.stats?.segments !== undefined,
  });
  return { config, reports, segmentReports };
}

/** One piece of the studio, alone: the real component, in the chosen theme. */
function EntryPage() {
  const { slug } = designSystemEntryRoute.useParams();
  const { mode } = useDesignSystem();
  const samples = useSamples();
  const entry = entryOf(slug);
  if (!entry) return null;
  const themes = mode === 'both' ? [false, true] : [mode === 'dark'];

  return (
    <div className="flex-1">
      <PageHeader parent={{ label: 'Design system', to: '/design-system' }} title={entry.title} />
      <div className="px-6 pt-1 pb-6">
        <ul className="space-y-0.5">
          {entry.files.map((file) => (
            <li key={file}>
              <code className="font-mono text-xs break-all text-secondary">{file}</code>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm text-secondary">Used in: {entry.usedIn}</p>
      </div>
      {themes.map((dark) => (
        <Theme key={String(dark)} dark={dark} className="border-t">
          {mode === 'both' && (
            <div className="max-w-7xl px-4 pt-4 text-xs font-medium text-secondary uppercase sm:px-6">
              {dark ? 'Dark' : 'Light'}
            </div>
          )}
          <div className={cn(FRAME[entry.frame], mode === 'both' && 'pt-6')}>
            {entry.render(samples)}
          </div>
        </Theme>
      ))}
    </div>
  );
}

export const designSystemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/design-system',
  component: Layout,
});

export const designSystemIndexRoute = createRoute({
  getParentRoute: () => designSystemRoute,
  path: '/',
  component: Index,
});

export const designSystemEntryRoute = createRoute({
  getParentRoute: () => designSystemRoute,
  path: '$slug',
  loader: ({ params }) => {
    // oxlint-disable-next-line typescript/only-throw-error
    if (!entryOf(params.slug)) throw notFound();
  },
  component: EntryPage,
});

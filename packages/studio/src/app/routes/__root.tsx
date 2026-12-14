import type { QueryClient } from '@tanstack/react-query';
import { Link, Outlet, createRootRouteWithContext } from '@tanstack/react-router';
import { clsx } from 'clsx';
import type { i18n as I18n } from 'i18next';
import {
  Home,
  LayoutTemplate,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Shapes,
  Users,
  Workflow,
} from 'lucide-react';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { superellipse } from '../../components/corner-shape';
import { GitHubStar } from '../../components/github-star';
import { Brand } from '../../components/logo';
import { NavDrawer } from '../../components/nav-drawer';
import type { ResolvedStudioConfig, StudioError } from '../../config';
import { ToastProvider } from '../integrations/toast/toast-provider';
import { PageChromeProvider, useChromeSlotRef } from '../page-chrome';

/**
 * Shell: one full-height sidebar down the left, carrying the brand at its top,
 * and one header across the top of everything to its right. The header is the
 * only bar: sidebar toggle, then a breadcrumb saying where you are, an optional
 * centred title, and the view's actions on the right. Views fill it through
 * PageChrome rather than drawing bars of their own, so every page reads the
 * same way and the toggle is reachable whether the rail is open or shut.
 *
 * Routes are defined in code rather than by file convention. The studio ships
 * inside a package, so a file-based `routeTree.gen.ts` would have to be written
 * into the consumer's node_modules at dev time — code-based routing keeps the
 * package read-only.
 */
export interface RouterContext {
  queryClient: QueryClient;
  config: ResolvedStudioConfig;
  i18n: I18n;
}

/*
 * The pages, in the order Sendwend's console lists them: the overview, then who (people,
 * segments), then what reaches them (workflows, templates), then settings.
 */
const NAV = [
  { to: '/', label: 'nav.home', icon: Home, exact: true },
  { to: '/people', label: 'nav.people', icon: Users, exact: false },
  { to: '/segments', label: 'nav.segments', icon: Shapes, exact: false },
  { to: '/workflows', label: 'nav.workflows', icon: Workflow, exact: false },
  { to: '/templates', label: 'nav.templates', icon: LayoutTemplate, exact: false },
  { to: '/settings', label: 'nav.settings', icon: Settings, exact: true },
] as const;

const COLLAPSED_KEY = 'sendwend-studio-sidebar-collapsed';

/**
 * Read synchronously in the initializer, not in an effect: the sidebar's width
 * is layout, so recovering it a frame late would shove the whole view sideways
 * on every load.
 */
const readCollapsed = () =>
  typeof localStorage !== 'undefined' && localStorage.getItem(COLLAPSED_KEY) === 'true';

function RootLayout() {
  return (
    <PageChromeProvider>
      <Shell />
    </PageChromeProvider>
  );
}

/**
 * The header's three tracks: [toggle + breadcrumb] [title] [actions]. Equal
 * outer tracks keep the title dead-centre while space allows and squeeze the
 * sides — never overlap them — when it does not.
 */
function Header({
  collapsed,
  onToggle,
  onOpenNav,
}: {
  collapsed: boolean;
  onToggle: () => void;
  /** Below `md` there is no rail to collapse; the same slot opens the drawer. */
  onOpenNav: () => void;
}) {
  const { t } = useTranslation();
  const breadcrumbRef = useChromeSlotRef('breadcrumb');
  const titleRef = useChromeSlotRef('title');
  const actionsRef = useChromeSlotRef('actions');

  /*
   * Sticky rather than a fixed row above the scroller — see Shell for why the
   * whole column scrolls. It is the *only* thing that pins: search rows and
   * table heads used to stack under it and the result read as three bars of
   * chrome, so they scroll away now and the header alone stays. z-20 rather
   * than higher so a drawer's scrim (also z-20, and later in the tree) dims it.
   */
  return (
    <header className="header-fill sticky top-0 z-20 grid h-14 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-4">
      <div className="flex min-w-0 items-center gap-3">
        {/*
          Two buttons in one slot rather than one button with two behaviours:
          the icon, the label and the action all differ, and exactly one is
          rendered at any width, so the breadcrumb never shifts. Deciding in JS
          would mean measuring the viewport to draw a button.
        */}
        {/* Its own label rather than the rail's: this opens a drawer over the
            page, it does not widen anything. */}
        <button
          type="button"
          onClick={onOpenNav}
          aria-label={t('nav.menu')}
          title={t('nav.menu')}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-primary md:hidden"
          style={superellipse}
        >
          <Menu className="size-4" strokeWidth={2} />
        </button>
        <button
          type="button"
          onClick={onToggle}
          aria-label={t(collapsed ? 'nav.expand' : 'nav.collapse')}
          title={t(collapsed ? 'nav.expand' : 'nav.collapse')}
          className="hidden size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-primary md:flex"
          style={superellipse}
        >
          {collapsed ? (
            <PanelLeftOpen className="size-4" strokeWidth={2} />
          ) : (
            <PanelLeftClose className="size-4" strokeWidth={2} />
          )}
        </button>
        <div ref={breadcrumbRef} className="flex min-w-0 items-center" />
      </div>
      {/*
        Never hidden when empty. display:none takes the title out of the grid,
        and the actions div then auto-places into this auto-sized track instead
        of the right-hand one — the actions end up hugging the breadcrumb. Empty,
        the auto track is 0px, which is all "hidden" would have bought.
      */}
      <div ref={titleRef} className="text-sm font-semibold" />
      <div ref={actionsRef} className="flex items-center justify-end gap-2" />
    </header>
  );
}

/**
 * The project failed to load or to compile. Shown in place of every view —
 * a list of nothing would read as "this project has no workflows". The
 * message is compileConfig's own, which names the workflow and the node.
 */
function ProjectError({ error }: { error: StudioError }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <div
        role="alert"
        className="max-w-2xl rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-300"
        style={superellipse}
      >
        <p className="font-medium">{t(`project.error.${error.kind}`)}</p>
        <pre className="mt-3 font-mono text-xs break-words whitespace-pre-wrap">
          {error.message}
        </pre>
        <p className="mt-3 text-xs opacity-80">{t('project.errorHint')}</p>
      </div>
    </div>
  );
}

function Shell() {
  const { t } = useTranslation();
  const { config } = Route.useRouteContext();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  /* Narrow viewports only; never persisted — a drawer is a gesture, not a layout. */
  const [navOpen, setNavOpen] = useState(false);

  const toggle = useCallback(() => {
    setCollapsed((open) => {
      localStorage.setItem(COLLAPSED_KEY, String(!open));
      return !open;
    });
  }, []);

  const closeNav = useCallback(() => setNavOpen(false), []);

  /*
   * Identical padding in both states, so the icon sits at the same x whether the
   * rail is open or shut and the collapse animates as pure width. Centring the
   * icon instead would apply the moment the class flips, throwing it to the
   * middle of a still-full-width panel and then dragging it back left as the
   * width caught up — the animation read as a bounce.
   *
   * That fixes the rail's width too: 12px of nav padding + 10px of item padding
   * + a 16px icon puts it 2px left of the 64px rail's centre once shut,
   * in line with the logo's mark above.
   *
   * The height is pinned for the same reason it is not padded: with `py-2` the
   * box was as tall as its content, so losing the label shrank every item by
   * 4px the instant the state flipped.
   */
  /*
   * The console's nav item, as Sendwend's console writes it: px-2.5 py-2, gap-2.5,
   * text-sm font-medium, a 16px icon; hover and the current page share one fill. Two studio
   * adjustments: the fill is --color-selected (the studio's --color-hover is a step lighter than
   * cloud's, so `selected` is the same gray-100), and the label never wraps and the row keeps its
   * 36px (min-h-9) when the collapsed rail drops the label, so nothing shifts.
   */
  const itemClass = clsx(
    'flex min-h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-secondary',
    'hover:bg-selected hover:text-primary data-[status=active]:bg-selected data-[status=active]:text-primary',
    'overflow-hidden whitespace-nowrap'
  );
  const railLink = (item: (typeof NAV)[number]) => (
    <Link
      key={item.to}
      to={item.to}
      activeOptions={{ exact: item.exact }}
      className={itemClass}
      title={collapsed ? t(item.label) : undefined}
    >
      <item.icon className="size-4 shrink-0" strokeWidth={2} />
      {!collapsed && t(item.label)}
    </Link>
  );

  return (
    <div className="flex h-full font-sans text-primary">
      {/* Gone below `md`, not merely narrowed: 64px of icons is a fifth of a
          phone's width, and the drawer below carries the same items. */}
      <aside
        className={clsx(
          'hidden shrink-0 flex-col overflow-hidden border-r border-border bg-card md:flex',
          'transition-[width] duration-200 ease-out',
          collapsed ? 'w-16' : 'w-64'
        )}
      >
        <Brand collapsed={collapsed} />

        <nav className="flex flex-col gap-0.5 px-3">{NAV.map(railLink)}</nav>

        {/* Pinned to the foot of the rail: the open-source repo, one click from a star. */}
        <div className="mt-auto flex flex-col gap-0.5 px-3 pb-4">
          <GitHubStar collapsed={collapsed} />
        </div>
      </aside>

      {/*
        One scrollport for everything right of the rail. The column used to be
        a flex stack whose content area scrolled, which drew a short bar inset
        below the header; scrolling the column itself runs the bar the full
        height of the viewport and lets the header ride along as `sticky`.
        Views must therefore not scroll internally — the canvas is the one
        exception, and it says so at its own root.
      */}
      <div className="min-w-0 flex-1 overflow-y-auto bg-page">
        <Header collapsed={collapsed} onToggle={toggle} onOpenNav={() => setNavOpen(true)} />
        {/*
          A short page still has to fill the viewport: empty states centre in
          it and the preview stages paint their dot grid across it. The
          percentage resolves because the scrollport's own height is definite,
          and a long page simply outgrows the minimum.
        */}
        <main className="flex min-h-[calc(100%-3.5rem)] min-w-0 flex-col">
          {config.error !== undefined ? <ProjectError error={config.error} /> : <Outlet />}
        </main>
      </div>

      {/* After the content column, not before it: the scrim and the header
          are both z-20, so only tree order puts the scrim over the header. */}
      <NavDrawer open={navOpen} onClose={closeNav}>
        {NAV.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ exact: item.exact }}
            className={itemClass}
            /* Picking a destination is the drawer's whole job; staying open
               after the page behind it changed would only hide the answer. */
            onClick={closeNav}
          >
            <item.icon className="size-4 shrink-0" strokeWidth={2} />
            {t(item.label)}
          </Link>
        ))}
      </NavDrawer>

      <ToastProvider />
    </div>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
});

import { useQuery } from '@tanstack/react-query';
import { Outlet, createRoute, useLocation, useNavigate } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { FlaskConical } from 'lucide-react';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/button';
import { EmailThumbnail } from '../../components/email-thumbnail';
import { SearchInput } from '../../components/input/search-input';
import { NodeInspector, type NodeSource } from '../../components/node-inspector';
import { PushThumbnail } from '../../components/push-thumbnail';
import { Select } from '../../components/select';
import { Tabs } from '../../components/tabs';
import { findNode } from '../../components/template-refs';
import { NodeRunDetails, TestRunPanel } from '../../components/test-run-panel';
import { useTestRun } from '../../components/test-run-state';
import { WorkflowCanvas } from '../../components/workflow-canvas';
import {
  WORKFLOW_STATES,
  WorkflowList,
  type WorkflowState,
  workflowState,
} from '../../components/workflow-list';
import { displayName } from '../../utils/label';
import { lookup } from '../../utils/lookup';
import { formatIssues, resolvePush } from '../../utils/template-content';
import { useEmailPreview } from '../email-preview';
import { FirstRun, LoadError, Missing, NoMatches, SourceNotice } from '../empty';
import { useTheme } from '../integrations/theme/root-provider';
import { PageHeader } from '../page-header';
import { studioGet } from '../studio';
import { useSearch } from '../use-search';
import { Route as rootRoute } from './__root';

/* ---------------------------------- List ---------------------------------- */

/** The status select's value for every workflow but the archived ones; states never start with a colon. */
const ALL = ':all';

function WorkflowsIndex() {
  const { config } = workflowsIndexRoute.useRouteContext();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [state, setState] = useState<WorkflowState | typeof ALL>(ALL);

  const items = useMemo(
    () => Object.entries(config.workflows).map(([key, ir]) => ({ key, ir })),
    [config]
  );

  const reportsQuery = useQuery({
    queryKey: ['reports'],
    queryFn: async () => (await config.stats?.reports?.()) ?? [],
    enabled: config.stats?.reports !== undefined,
  });
  const reports = reportsQuery.data;

  /* Everything a workflow is known by: key, name, description. */
  const matches = useSearch(config.stats, 'workflows', query);
  /* The state each card shows: Stopping and Stopped need the numbers' in-flight count. */
  const active = new Map((reports ?? []).map((report) => [report.id, report.active]));
  const inState = (ir: (typeof items)[number]['ir']) => {
    const current = workflowState(ir, active.get(ir.id) ?? 0);
    return state === ALL ? current !== 'archived' : current === state;
  };
  const filtered = items.filter(
    ({ key, ir }) => inState(ir) && matches(key, ir.meta?.name, ir.meta?.description)
  );
  const archived = items.filter(({ ir }) => ir.status === 'archived').length;
  const stateOptions = [
    { value: ALL, label: t('workflows.allStates') },
    ...WORKFLOW_STATES.map((value) => ({ value, label: t(`workflows.state.${value}`) })),
  ];

  if (items.length === 0) {
    return (
      <div className="flex-1">
        <PageHeader title={t('workflows.title')} />
        <div className="px-6 pb-6">
          <FirstRun config={config} />
        </div>
      </div>
    );
  }

  return (
    /* Nothing here scrolls: the shell's content column is the one scrollport. */
    <div className="flex-1">
      <PageHeader
        title={t('workflows.title')}
        description={[
          t('workflows.listDescription', { count: items.length }),
          ...(state === ALL && archived > 0
            ? [t('workflows.archivedHidden', { count: archived })]
            : []),
        ].join('')}
      >
        <SearchInput
          size="md"
          className="sm:flex-1"
          placeholder={t('workflows.searchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select
          className="sm:w-56"
          aria-label={t('workflows.stateFilter')}
          options={stateOptions}
          value={state}
          onChange={(value) => setState(value as WorkflowState | typeof ALL)}
        />
      </PageHeader>
      <div className="px-6 pb-6">
        {config.stats?.reports === undefined && (
          <SourceNotice
            stats={config.stats}
            functions={['reports']}
            title={t('workflows.noSource')}
          />
        )}
        {reportsQuery.isError && (
          <LoadError title={t('workflows.numbersFailed')} query={reportsQuery} className="mb-3" />
        )}
        {filtered.length === 0 ? (
          <NoMatches
            title={
              query.trim() === ''
                ? t('workflows.noneInState')
                : t('workflows.noMatches', { query: query.trim() })
            }
            searched={query.trim() !== ''}
            filters={state !== ALL}
            onClear={() => {
              setQuery('');
              setState(ALL);
            }}
          />
        ) : (
          <WorkflowList
            items={filtered}
            {...(reports !== undefined ? { reports } : {})}
            onOpen={(key) => void navigate({ to: '/workflows/$id', params: { id: key } })}
          />
        )}
      </div>
    </div>
  );
}

export const workflowsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workflows',
  component: WorkflowsIndex,
});

/* --------------------------- Detail (tabbed shell) -------------------------- */

const TABS = [
  { to: '/workflows/$id', label: 'workflows.tabs.overview', exact: true },
  { to: '/workflows/$id/workflow', label: 'workflows.tabs.canvas', exact: true },
] as const;

function WorkflowDetail() {
  const { id } = workflowDetailRoute.useParams();
  const { config } = workflowDetailRoute.useRouteContext();
  const pathname = useLocation({ select: (location) => location.pathname });
  /* Both tab paths are exact, so the active one is whichever equals the URL. */
  const activeTab =
    TABS.find((tab) => tab.to.replace('$id', id) === decodeURIComponent(pathname)) ?? TABS[0];
  const { t } = useTranslation();

  const ir = lookup(config.workflows, id);

  if (ir === undefined) {
    return (
      <>
        <PageHeader parent={{ label: t('nav.workflows'), to: '/workflows' }} title={id} />
        <Missing
          title={t('workflows.notFound', { id })}
          to="/workflows"
          back={t('workflows.backTo')}
        >
          {t('workflows.notFoundHint')}
        </Missing>
      </>
    );
  }

  /* One title row: back to the list, which workflow, and its views. */
  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        parent={{ label: t('nav.workflows'), to: '/workflows' }}
        title={displayName(ir.meta?.name, id)}
      >
        <Tabs
          className="w-fit"
          items={TABS.map((tab) => ({ to: tab.to, label: t(tab.label), exact: tab.exact }))}
          params={{ id }}
        />
      </PageHeader>

      {/*
        `min-h-0` only for the canvas. Every other tab is a document that
        grows and scrolls with the shell; the canvas must stay inside the
        viewport because react-flow owns pan and zoom within a fixed frame and
        the floating inspector's max-h hangs off that frame's height.
      */}
      <div className={clsx('flex flex-1 flex-col', activeTab === TABS[1] && 'min-h-0')}>
        <Outlet />
      </div>
    </div>
  );
}

export const workflowDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/workflows/$id',
  component: WorkflowDetail,
});

/* --------------------------------- Canvas --------------------------------- */

const SELECTION_KEY = 'sendwend-studio:canvas-selection';
const TESTING_KEY = 'sendwend-studio:test-run-open';

/** The node last selected on `workflowId`'s canvas in this tab, if any. */
export function rememberedSelection(workflowId: string): string | undefined {
  if (typeof sessionStorage === 'undefined') return undefined;
  return sessionStorage.getItem(`${SELECTION_KEY}:${workflowId}`) ?? undefined;
}

/** Keep (or, with no node, forget) the selection of `workflowId`'s canvas: each workflow remembers its own. */
export function rememberSelection(workflowId: string, nodeId: string | undefined): void {
  const key = `${SELECTION_KEY}:${workflowId}`;
  if (nodeId === undefined) sessionStorage.removeItem(key);
  else sessionStorage.setItem(key, nodeId);
}

function CanvasTab() {
  const { t } = useTranslation();
  const { id } = workflowDetailRoute.useParams();
  const { config } = workflowDetailRoute.useRouteContext();
  const navigate = useNavigate();
  const { resolved } = useTheme();
  /*
   * Selection outlives a reload. Editing a workflow in the editor can
   * full-reload the page; without this the panel you were reading vanishes and
   * you lose your place.
   */
  const [selectedId, setSelectedId] = useState<string | undefined>(() => rememberedSelection(id));
  const select = useCallback(
    (nodeId: string | undefined) => {
      setSelectedId(nodeId);
      rememberSelection(id, nodeId);
    },
    [id]
  );

  /* The test run panel stays open across reloads, like the selection. */
  const [testing, setTesting] = useState<boolean>(
    () => sessionStorage.getItem(`${TESTING_KEY}:${id}`) === '1'
  );
  const toggleTesting = (open: boolean) => {
    setTesting(open);
    if (open) sessionStorage.setItem(`${TESTING_KEY}:${id}`, '1');
    else sessionStorage.removeItem(`${TESTING_KEY}:${id}`);
  };
  const ir = lookup(config.workflows, id);
  /* One run for the page: the panel and the details beside a node read and force the same one. */
  const testRun = useTestRun(id, ir, testing);
  /* Asked to bring a node into view (a timeline step, a forced choice); `n` asks again. */
  const [focus, setFocus] = useState<{ id: string; n: number } | undefined>();
  const locate = useCallback(
    (nodeId: string) => {
      select(nodeId);
      setFocus((last) => ({ id: nodeId, n: (last?.n ?? 0) + 1 }));
    },
    [select]
  );
  const selected =
    ir !== undefined && selectedId !== undefined ? findNode(ir, selectedId) : undefined;
  const loc = selected?.meta?.loc;

  const statsQuery = useQuery({
    queryKey: ['node-stats', ir?.id],
    queryFn: async () => (await config.stats?.nodeStats?.(ir?.id ?? '')) ?? {},
    enabled: ir !== undefined && config.stats?.nodeStats !== undefined,
  });
  const stats = statsQuery.data;

  /*
   * The DSL records where each node was built, but in the position of the
   * module Vite served — the dev server owns the source map that turns that
   * back into a line on disk, so resolving it is a round trip, not a lookup.
   * Navigation only: a failed lookup leaves the source row out and nothing
   * else waits on it.
   */
  const { data: source } = useQuery({
    queryKey: ['node-source', loc],
    queryFn: () => studioGet<NodeSource>('/__studio/node', { ...loc }),
    enabled: loc !== undefined,
    retry: false,
  });

  /*
   * A message node shows what it sends, rendered from the template's own
   * validated `preview` — the same props, the same render and the same
   * failure the templates page shows. Email is the one channel with a
   * document; the query is keyed like the templates page's, so a template
   * seen there (or here) is already rendered for the other.
   */
  const message = selected?.type === 'message' ? selected : undefined;
  const emailModule =
    message?.channel === 'email' ? lookup(config.emails, message.template) : undefined;
  const emailPreview = useEmailPreview(emailModule, message?.template ?? '', config.email);
  /* A push has no document: its notification is drawn into the OS banner. */
  const pushModule =
    message?.channel === 'push' ? lookup(config.pushes, message.template) : undefined;
  const push =
    message !== undefined && pushModule !== undefined ? resolvePush(pushModule) : undefined;

  if (ir === undefined) return null;

  const openTemplate = () => {
    if (message !== undefined)
      void navigate({
        to: '/templates/$key',
        params: { key: message.template },
        search: { channel: message.channel },
      });
  };
  let preview: ReactNode;
  if (message?.channel === 'email') {
    preview = (
      <EmailThumbnail
        html={emailPreview.data?.status === 'ok' ? emailPreview.data.html : undefined}
        loading={emailModule !== undefined && emailPreview.isPending}
        error={
          emailPreview.data?.status === 'invalid'
            ? formatIssues(emailPreview.data.failure)
            : emailPreview.error?.message
        }
        registered={emailModule !== undefined}
        scheme={resolved}
        onOpen={openTemplate}
      />
    );
  } else if (message?.channel === 'push') {
    preview = (
      <PushThumbnail
        appName={config.title ?? 'App'}
        title={push?.ok === true ? push.push.title : message.template}
        body={push?.ok === true ? push.push.body : ''}
        {...(push?.ok === false ? { error: formatIssues(push.failure) } : {})}
        registered={pushModule !== undefined}
        scheme={resolved}
        onOpen={openTemplate}
      />
    );
  }

  const nodeRun = testing && selected !== undefined ? testRun.nodeRun(selected.id) : undefined;
  const inspector =
    selected === undefined ? undefined : (
      <NodeInspector
        node={selected}
        beside={testing}
        {...(source !== undefined ? { source } : {})}
        {...(preview !== undefined ? { preview } : {})}
        {...(nodeRun !== undefined
          ? {
              run: (
                <NodeRunDetails
                  node={selected}
                  run={nodeRun}
                  onForce={(value) => testRun.force(selected.id, value)}
                />
              ),
            }
          : {})}
        onClose={() => select(undefined)}
      />
    );

  return (
    /* The exception to the shell's one-scrollport rule: this pane is pinned to
       the viewport rather than growing the page. */
    <div className="relative flex min-h-0 flex-1 flex-col border-t border-border">
      {/*
        Absolute rather than a flex child: the shell's main column is sized by
        min-height, so its height is `auto` and the canvas's own `height: 100%`
        has nothing definite to resolve against — it collapses to zero. Filling
        an already-positioned parent sidesteps percentage resolution entirely.
      */}
      {/*
        With the test run open, the canvas gives up the panel's column rather than sitting
        under it, and remounts so react-flow fits the graph to what is left.
      */}
      <div className={clsx('absolute inset-y-0 left-0', testing ? 'right-[25rem]' : 'right-0')}>
        <WorkflowCanvas
          key={`${id}:${testing ? 'test' : 'view'}`}
          ir={ir}
          colorMode={resolved}
          {...(stats !== undefined ? { stats } : {})}
          selectedId={selectedId}
          onSelectNode={select}
          run={testing ? testRun.canvas : undefined}
          focus={focus}
          {...(testing && inspector !== undefined ? { detail: inspector } : {})}
        />
      </div>
      {!testing && (
        <div className="absolute top-4 left-4 z-10">
          <Button
            size="sm"
            variant="outline"
            className="gap-2 bg-card"
            onClick={() => toggleTesting(true)}
          >
            <FlaskConical size={14} strokeWidth={2} aria-hidden />
            {t('testRun.open')}
          </Button>
        </div>
      )}
      {testing && (
        <div className="absolute top-4 right-4 z-10 flex max-h-[calc(100%-2rem)]">
          <TestRunPanel
            ir={ir}
            testRun={testRun}
            onClose={() => toggleTesting(false)}
            onLocate={locate}
          />
        </div>
      )}
      {/* The graph is the code's and stays; only the count of people on each step is missing. */}
      {statsQuery.isError && (
        <LoadError
          title={t('workflows.waitingFailed')}
          query={statsQuery}
          className="absolute bottom-4 left-16 z-10 max-w-sm shadow-lg dark:bg-red-950"
        />
      )}
      {/*
        Floating, not docked: a docked column resizes the canvas every time a
        node is picked, which shifts the drawing under the cursor. Over the
        canvas, the drawing stays put and the card is dismissable in place.
        Capped to the pane's height so a long inspector scrolls inside itself.
        z-10 clears react-flow's own panels (controls sit at z-5).
      */}
      {/* With a test run, the details sit beside their node on the canvas instead. */}
      {!testing && inspector !== undefined && (
        <div className="absolute top-4 right-4 z-10 flex max-h-[calc(100%-2rem)]">{inspector}</div>
      )}
    </div>
  );
}

export const workflowCanvasRoute = createRoute({
  getParentRoute: () => workflowDetailRoute,
  path: '/workflow',
  component: CanvasTab,
});

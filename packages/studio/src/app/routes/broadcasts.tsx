import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, Outlet, createRoute, useLocation, useNavigate } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { RotateCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeIR, WorkflowIR } from 'sendwend';
import { Badge, type BadgeTone } from '../../components/badge';
import { Button } from '../../components/button';
import { Card, CardHeader } from '../../components/card';
import { ConditionRules } from '../../components/condition';
import { EmailThumbnail } from '../../components/email-thumbnail';
import { SearchInput } from '../../components/input/search-input';
import { PushThumbnail } from '../../components/push-thumbnail';
import { Tabs } from '../../components/tabs';
import { WorkflowList, WorkflowStateBadge, workflowState } from '../../components/workflow-list';
import type { BroadcastRunReport } from '../../config';
import { cn } from '../../utils/cn';
import { displayName } from '../../utils/label';
import { lookup } from '../../utils/lookup';
import {
  type Props,
  formatIssues,
  previewPropsOf,
  resolvePush,
} from '../../utils/template-content';
import { useEmailPreview } from '../email-preview';
import { LoadError, Missing, NoMatches, SourceNotice } from '../empty';
import { useTheme } from '../integrations/theme/root-provider';
import { PageHeader } from '../page-header';
import { useSearch } from '../use-search';
import { Route as rootRoute } from './__root';
import { MetricsTab } from './metrics';
import { CanvasTab } from './workflows';

/*
 * Broadcasts: the `broadcast()` definitions, sends a person launches. Defined in the code like a
 * workflow, so this page is not an editor: it shows who a launch reaches, what it sends and how
 * the launches went; launching is the API's.
 */

/** Whether `ir` is a broadcast rather than a workflow: the two have their own pages. */
export const isBroadcast = (ir: WorkflowIR) => ir.trigger.type === 'broadcast';

/* ---------------------------------- List ---------------------------------- */

function BroadcastsIndex() {
  const { config } = broadcastsIndexRoute.useRouteContext();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [query, setQuery] = useState('');

  const items = useMemo(
    () =>
      Object.entries(config.workflows)
        .filter(([, ir]) => isBroadcast(ir))
        .map(([key, ir]) => ({ key, ir })),
    [config]
  );
  const reportsQuery = useQuery({
    queryKey: ['reports'],
    queryFn: async () => (await config.stats?.reports?.()) ?? [],
    enabled: config.stats?.reports !== undefined,
  });
  const reports = reportsQuery.data;
  /* Where each stands is its latest launch: none yet, scheduled, sending, or how the last went. */
  const runs = useQueries({
    queries: items.map(({ ir }) => ({
      queryKey: ['broadcast-runs', ir.id],
      queryFn: async () => (await config.stats?.broadcastRuns?.(ir.id)) ?? [],
      enabled: config.stats?.broadcastRuns !== undefined,
    })),
  });
  const latest = new Map(items.map(({ ir }, index) => [ir.id, runs[index]?.data?.at(0)]));
  const stateBadge = (ir: WorkflowIR) => {
    // Not running: its own state (a draft or a stopped one cannot be launched)
    if (ir.status !== undefined) return <WorkflowStateBadge state={workflowState(ir, 0)} />;
    if (config.stats?.broadcastRuns === undefined) return null;
    const run = latest.get(ir.id);
    return (
      <Badge tone={run === undefined ? 'gray' : RUN_TONE[run.status]}>
        <span aria-hidden className="size-1.5 rounded-full bg-current" />
        {t(run === undefined ? 'broadcasts.notLaunched' : `broadcasts.status.${run.status}`)}
      </Badge>
    );
  };
  const matches = useSearch(config.stats, 'workflows', query);
  const filtered = items.filter(({ key, ir }) => matches(key, ir.meta?.name, ir.meta?.description));

  if (items.length === 0) {
    return (
      <div className="flex-1">
        <PageHeader title={t('broadcasts.title')} />
        <div className="px-6 pb-6">
          <Card className="px-5 py-5">
            <h2 className="text-sm font-semibold">{t('broadcasts.none')}</h2>
            <p className="mt-1 text-sm text-secondary">{t('broadcasts.noneHint')}</p>
            <pre className="mt-3 overflow-x-auto rounded-lg border border-border bg-page px-3.5 py-3 font-mono text-xs leading-relaxed text-secondary">
              {`export const productUpdate = broadcast({ id: 'product_update', audience: purchaser })
  .email(email.product_update);

defineConfig({ workflows, broadcasts: [productUpdate] });`}
            </pre>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1">
      <PageHeader
        title={t('broadcasts.title')}
        description={t('broadcasts.listDescription', { count: items.length })}
      >
        <SearchInput
          size="md"
          className="sm:flex-1"
          placeholder={t('broadcasts.searchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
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
            title={t('broadcasts.noMatches', { query: query.trim() })}
            searched
            filters={false}
            onClear={() => setQuery('')}
          />
        ) : (
          <WorkflowList
            items={filtered}
            {...(reports !== undefined ? { reports } : {})}
            stateBadge={stateBadge}
            onOpen={(key) => void navigate({ to: '/broadcasts/$id', params: { id: key } })}
          />
        )}
      </div>
    </div>
  );
}

export const broadcastsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/broadcasts',
  component: BroadcastsIndex,
});

/* --------------------------- Detail (tabbed shell) -------------------------- */

const TABS = [
  { to: '/broadcasts/$id', label: 'broadcasts.tabs.overview', exact: true },
  { to: '/broadcasts/$id/flow', label: 'broadcasts.tabs.flow', exact: true },
  { to: '/broadcasts/$id/metrics', label: 'broadcasts.tabs.metrics', exact: true },
] as const;

function BroadcastDetail() {
  const { id } = broadcastDetailRoute.useParams();
  const { config } = broadcastDetailRoute.useRouteContext();
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeTab =
    TABS.find((tab) => tab.to.replace('$id', id) === decodeURIComponent(pathname)) ?? TABS[0];
  const { t } = useTranslation();
  const ir = lookup(config.workflows, id);

  if (ir === undefined || !isBroadcast(ir)) {
    return (
      <>
        <PageHeader parent={{ label: t('nav.broadcasts'), to: '/broadcasts' }} title={id} />
        <Missing
          title={t('broadcasts.notFound', { id })}
          to="/broadcasts"
          back={t('broadcasts.backTo')}
        >
          {t('workflows.notFoundHint')}
        </Missing>
      </>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        parent={{ label: t('nav.broadcasts'), to: '/broadcasts' }}
        title={displayName(ir.meta?.name, id)}
      >
        <Tabs
          className="w-fit"
          items={TABS.map((tab) => ({ to: tab.to, label: t(tab.label), exact: tab.exact }))}
          params={{ id }}
        />
      </PageHeader>
      <div className={clsx('flex flex-1 flex-col', activeTab === TABS[1] && 'min-h-0')}>
        <Outlet />
      </div>
    </div>
  );
}

export const broadcastDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/broadcasts/$id',
  component: BroadcastDetail,
});

/* -------------------------------- Overview -------------------------------- */

const RUN_TONE: Record<BroadcastRunReport['status'], BadgeTone> = {
  scheduled: 'blue',
  sending: 'amber',
  done: 'green',
  canceled: 'gray',
  missed: 'red',
};

/** The message steps of a flow, in order, whatever branch they sit on. */
function messageSteps(nodes: readonly NodeIR[]): Extract<NodeIR, { type: 'message' }>[] {
  return nodes.flatMap((node) => {
    switch (node.type) {
      case 'message':
        return [node];
      case 'branch':
        return [
          ...node.cases.flatMap((branchCase) => messageSteps(branchCase.flow)),
          ...messageSteps(node.otherwise ?? []),
        ];
      case 'cohort':
        return node.arms.flatMap((arm) => messageSteps(arm.flow));
      case 'wait_until':
        return Array.isArray(node.onTimeout) ? messageSteps(node.onTimeout) : [];
      default:
        return [];
    }
  });
}

type MessageStep = Extract<NodeIR, { type: 'message' }>;

/**
 * The props a step's preview renders with: the template's own `preview`, with the values the
 * broadcast fixes in the code (a coupon code) over them. A prop read from the person or the
 * trigger keeps the template's sample value.
 */
function stepProps(preview: Props, step: MessageStep): Props {
  const fixed = Object.entries(step.props).filter(
    ([, value]) => value === null || typeof value !== 'object'
  );
  return { ...preview, ...Object.fromEntries(fixed) };
}

/**
 * What a message step sends, drawn as the canvas inspector draws it, with the broadcast's own
 * props. Email and push have a picture; other channels show none.
 */
function StepPreview({ step }: { step: MessageStep }) {
  const { config } = rootRoute.useRouteContext();
  const { resolved } = useTheme();
  const navigate = useNavigate();
  const emailModule = step.channel === 'email' ? lookup(config.emails, step.template) : undefined;
  const email = useEmailPreview(
    emailModule,
    step.template,
    config.email,
    emailModule === undefined ? undefined : stepProps(previewPropsOf(emailModule), step)
  );
  const open = () =>
    void navigate({
      to: '/templates/$key',
      params: { key: step.template },
      search: { channel: step.channel },
    });
  if (step.channel === 'email') {
    return (
      <EmailThumbnail
        html={email.data?.status === 'ok' ? email.data.html : undefined}
        loading={emailModule !== undefined && email.isPending}
        error={
          email.data?.status === 'invalid' ? formatIssues(email.data.failure) : email.error?.message
        }
        registered={emailModule !== undefined}
        scheme={resolved}
        onOpen={open}
      />
    );
  }
  if (step.channel === 'push') {
    const pushModule = lookup(config.pushes, step.template);
    const push =
      pushModule === undefined
        ? undefined
        : resolvePush(pushModule, stepProps(previewPropsOf(pushModule), step));
    return (
      <PushThumbnail
        appName={config.title ?? 'App'}
        title={push?.ok === true ? push.push.title : step.template}
        body={push?.ok === true ? push.push.body : ''}
        {...(push?.ok === false ? { error: formatIssues(push.failure) } : {})}
        registered={pushModule !== undefined}
        scheme={resolved}
        onOpen={open}
      />
    );
  }
  return null;
}

/** Rows shown before "show all". */
const ZONES_SHOWN = 6;

/** The audience per time zone, most first; the people with none set on a line of their own. */
function TimeZones({ zones, total }: { zones: Record<string, number>; total: number }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const rows = Object.entries(zones).sort(
    ([a, left], [b, right]) => right - left || a.localeCompare(b)
  );
  const shown = all ? rows : rows.slice(0, ZONES_SHOWN);
  /* Bars are against the largest zone, so the first fills its track. */
  const max = rows[0]?.[1] ?? 1;
  const offset = (zone: string) =>
    new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date())
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
  return (
    <div className="border-b px-4 py-3 sm:px-5">
      <p className="text-xs font-medium text-secondary">
        {t('broadcasts.byTimeZone', { count: rows.length })}
      </p>
      <ul className="mt-3 grid grid-cols-[minmax(0,11rem)_minmax(3rem,1fr)_auto_2.5rem] items-center gap-x-3 gap-y-2.5 text-sm">
        {shown.map(([zone, count]) => (
          <li key={zone} className="col-span-4 grid grid-cols-subgrid items-center">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className={cn('truncate', zone === '' && 'text-secondary')}>
                {zone === '' ? t('broadcasts.noTimeZone') : zone.replaceAll('_', ' ')}
              </span>
              {zone !== '' && (
                <span className="shrink-0 text-xs text-secondary tabular-nums">{offset(zone)}</span>
              )}
            </span>
            <span className="h-2 overflow-hidden rounded-full bg-black/5 dark:bg-white/10">
              <span
                className={cn(
                  'block h-full rounded-full',
                  zone === '' ? 'bg-secondary/40' : 'bg-accent-stroke'
                )}
                style={{ width: `${Math.max(1.5, (count / max) * 100)}%` }}
              />
            </span>
            <span className="text-right font-medium tabular-nums">
              {count.toLocaleString(i18n.language)}
            </span>
            <span className="text-right text-xs text-secondary tabular-nums">
              {Math.round((count / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
      {rows.length > ZONES_SHOWN && (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className="mt-2 text-xs font-medium text-accent-text hover:underline"
        >
          {all ? t('broadcasts.fewerZones') : t('broadcasts.allZones', { count: rows.length })}
        </button>
      )}
    </div>
  );
}

function OverviewTab() {
  const { id } = broadcastDetailRoute.useParams();
  const { config } = broadcastDetailRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const ir = lookup(config.workflows, id);
  const audienceQuery = useQuery({
    queryKey: ['broadcast-audience', id],
    queryFn: () => config.stats?.broadcastAudience?.(id),
    enabled: config.stats?.broadcastAudience !== undefined,
    // A count of the whole audience: asked for again, not on every focus
    refetchOnWindowFocus: false,
  });
  const counted = audienceQuery.data ?? undefined;
  const runsQuery = useQuery({
    queryKey: ['broadcast-runs', id],
    queryFn: async () => (await config.stats?.broadcastRuns?.(id)) ?? [],
    enabled: config.stats?.broadcastRuns !== undefined,
  });
  if (ir?.trigger.type !== 'broadcast') return null;
  const audience = ir.trigger.filter;
  const time = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  const steps = messageSteps(ir.flow);
  const segmentName = (segment: string) =>
    displayName(config.segments.find((other) => other.id === segment)?.meta?.name, segment);
  const runs = runsQuery.data ?? [];
  const live = runs.find(
    (run): run is BroadcastRunReport & { status: 'scheduled' | 'sending' } =>
      run.status === 'scheduled' || run.status === 'sending'
  );

  return (
    <div className="grid gap-4 px-6 pt-2 pb-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        <Card>
          <CardHeader title={t('broadcasts.audience')} description={t('broadcasts.audienceHint')} />
          {config.stats?.broadcastAudience === undefined ? (
            <div className="px-4 pt-4 sm:px-5">
              <SourceNotice
                stats={config.stats}
                functions={['broadcastAudience']}
                title={t('broadcasts.noAudienceSource')}
              />
            </div>
          ) : (
            <div className="flex flex-wrap items-end justify-between gap-3 border-b px-4 py-4 sm:px-5">
              <div>
                <p className="text-xs text-secondary">{t('broadcasts.wouldReach')}</p>
                <p className="mt-0.5 text-2xl font-semibold tabular-nums">
                  {counted === undefined
                    ? audienceQuery.isError
                      ? '—'
                      : '…'
                    : counted.audience.toLocaleString(i18n.language)}
                </p>
                <p className="mt-1 text-xs text-muted">
                  {audienceQuery.isError
                    ? t('broadcasts.audienceFailed')
                    : counted === undefined
                      ? t('broadcasts.counting')
                      : t('broadcasts.countedAt', { at: time(counted.countedAt) })}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                disabled={audienceQuery.isFetching}
                onClick={() => void audienceQuery.refetch()}
              >
                <RotateCw
                  className={clsx('size-3.5', audienceQuery.isFetching && 'animate-spin')}
                  aria-hidden
                />
                {t('broadcasts.recount')}
              </Button>
            </div>
          )}
          {counted?.timeZones !== undefined && counted.audience > 0 && (
            <TimeZones zones={counted.timeZones} total={counted.audience} />
          )}
          <div className="px-4 py-4 text-sm sm:px-5">
            {audience === undefined ? (
              <p className="text-secondary">{t('broadcasts.everyone')}</p>
            ) : (
              <ConditionRules condition={audience} segmentName={segmentName} />
            )}
          </div>
        </Card>

        <Card>
          <CardHeader
            title={t('broadcasts.launches')}
            description={
              live === undefined
                ? t('broadcasts.launchesHint')
                : t(`broadcasts.live.${live.status}`, { at: time(live.at) })
            }
          />
          {config.stats?.broadcastRuns === undefined ? (
            <div className="px-4 pt-4 sm:px-5">
              <SourceNotice
                stats={config.stats}
                functions={['broadcastRuns']}
                title={t('broadcasts.noSource')}
              />
            </div>
          ) : runsQuery.isError ? (
            <div className="px-4 py-4 sm:px-5">
              <LoadError title={t('broadcasts.launchesFailed')} query={runsQuery} />
            </div>
          ) : runs.length === 0 ? (
            <p className="px-4 py-6 text-sm text-secondary sm:px-5">
              {runsQuery.isPending ? '…' : t('broadcasts.neverLaunched')}
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted">
                  <th className="px-4 py-2 font-medium sm:px-5">{t('broadcasts.columns.at')}</th>
                  <th className="px-2 py-2 font-medium">{t('broadcasts.columns.status')}</th>
                  <th className="px-2 py-2 text-right font-medium">
                    {t('broadcasts.columns.entered')}
                  </th>
                  <th className="px-4 py-2 text-right font-medium sm:px-5">
                    {t('broadcasts.columns.finished')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.at} className="border-b last:border-b-0">
                    <td className="px-4 py-2.5 tabular-nums sm:px-5">{time(run.at)}</td>
                    <td className="px-2 py-2.5">
                      <Badge tone={RUN_TONE[run.status]}>
                        {t(`broadcasts.status.${run.status}`)}
                      </Badge>
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      {run.entered.toLocaleString(i18n.language)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-secondary tabular-nums sm:px-5">
                      {run.finishedAt === undefined ? '—' : time(run.finishedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <Card>
          <CardHeader
            title={t('broadcasts.content')}
            action={
              <Link
                to="/broadcasts/$id/flow"
                params={{ id }}
                className="text-sm font-medium text-accent-text hover:underline"
              >
                {t('broadcasts.openFlow')}
              </Link>
            }
          />
          <ul className="flex flex-col divide-y">
            {steps.map((step) => (
              <li key={step.id} className="flex flex-col gap-2.5 px-4 py-3 sm:px-5">
                <div className="flex items-center justify-between gap-3">
                  <Link
                    to="/templates/$key"
                    params={{ key: step.template }}
                    search={{ channel: step.channel }}
                    className="min-w-0 truncate font-mono text-sm hover:underline"
                  >
                    {step.template}
                  </Link>
                  <Badge>{step.channel}</Badge>
                </div>
                <StepPreview step={step} />
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

export const broadcastOverviewRoute = createRoute({
  getParentRoute: () => broadcastDetailRoute,
  path: '/',
  component: OverviewTab,
});

export const broadcastFlowRoute = createRoute({
  getParentRoute: () => broadcastDetailRoute,
  path: '/flow',
  component: CanvasTab,
});

export const broadcastMetricsRoute = createRoute({
  getParentRoute: () => broadcastDetailRoute,
  path: '/metrics',
  component: MetricsTab,
});

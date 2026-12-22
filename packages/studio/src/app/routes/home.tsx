import { useQuery } from '@tanstack/react-query';
import { createRoute, redirect } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Stat } from '../../components/stat';
import { FirstRun, LoadError, MissingSource } from '../empty';
import { Deliverability, DeliverabilityBanner, DeliverabilityStatus } from '../home/deliverability';
import { Performance } from '../home/performance';
import { PageHeader } from '../page-header';
import { Route as rootRoute } from './__root';

function Home() {
  const { config } = homeRoute.useRouteContext();
  const { t } = useTranslation();
  const [statusOpen, setStatusOpen] = useState(false);

  const reportsQuery = useQuery({
    queryKey: ['reports'],
    queryFn: async () => (await config.stats?.reports?.()) ?? [],
    enabled: config.stats?.reports !== undefined,
  });
  const reports = reportsQuery.data;

  const totals = (reports ?? []).reduce(
    (acc, row) => ({
      entered: acc.entered + row.entered,
      active: acc.active + row.active,
      delivered: acc.delivered + (row.delivered ?? 0),
      opened: acc.opened + (row.opened ?? 0),
      clicked: acc.clicked + (row.clicked ?? 0),
      converted: acc.converted + row.converted,
    }),
    { entered: 0, active: 0, delivered: 0, opened: 0, clicked: 0, converted: 0 }
  );
  /* Both optional in a report: left out everywhere, they are not known, which is not a zero. */
  const reported = (key: 'delivered' | 'opened' | 'clicked') =>
    (reports ?? []).length === 0 || (reports ?? []).some((row) => row[key] !== undefined);
  const count = (value: number) => (reports ? value.toLocaleString() : '—');
  const percent = (part: number, whole: number) =>
    reports && whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—';

  if (Object.keys(config.workflows).length === 0) {
    return (
      <div className="flex-1">
        <PageHeader title={t('home.title')} description={t('home.subtitle')} />
        <div className="px-6 pb-6">
          <FirstRun config={config} />
        </div>
      </div>
    );
  }

  return (
    /* No scroll container of its own: the shell's content column is the only one. */
    <div className="flex-1">
      <DeliverabilityBanner
        source={config.stats?.deliverability}
        emails={config.emails}
        onOpen={() => setStatusOpen(true)}
      />
      <PageHeader
        title={t('home.title')}
        description={t('home.subtitle')}
        aside={
          <DeliverabilityStatus
            source={config.stats?.deliverability}
            emails={config.emails}
            open={statusOpen}
            setOpen={setStatusOpen}
          />
        }
      />
      <div className="px-6 pb-6">
        {reportsQuery.isError && (
          <LoadError title={t('home.failed')} query={reportsQuery} className="mb-3" />
        )}
        {config.stats?.reports === undefined ? (
          <MissingSource stats={config.stats} functions={['reports']} title={t('home.noSource')} />
        ) : (
          /* The funnel, five across from lg. */
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat
              label={t('home.active')}
              value={count(totals.active)}
              hint={t('home.activeHint')}
            />
            <Stat label={t('home.entered')} value={count(totals.entered)} />
            <Stat
              label={t('home.delivered')}
              value={reported('delivered') ? count(totals.delivered) : '—'}
            />
            <Stat
              label={t('home.openRate')}
              value={reported('opened') ? percent(totals.opened, totals.delivered) : '—'}
              {...(reports === undefined || !reported('delivered')
                ? {}
                : totals.delivered === 0
                  ? { hint: t('home.nothingDelivered') }
                  : reported('clicked')
                    ? {
                        hint: t('home.clicked', {
                          rate: percent(totals.clicked, totals.delivered),
                        }),
                      }
                    : {})}
            />
            <Stat
              label={t('home.converted')}
              value={count(totals.converted)}
              tone="good"
              {...(reports
                ? {
                    hint:
                      totals.entered === 0
                        ? t('home.nobodyEntered')
                        : t('home.conversionHint', {
                            rate: percent(totals.converted, totals.entered),
                          }),
                  }
                : {})}
            />
          </div>
        )}

        {config.stats?.deliverability !== undefined && (
          <div className="mt-10">
            <Deliverability source={config.stats.deliverability} />
          </div>
        )}

        {config.stats?.performance !== undefined && (
          <div className="mt-10">
            <Performance source={config.stats.performance} />
          </div>
        )}
      </div>
    </div>
  );
}

export const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: Home,
});

/** Settings was a page before it moved to the sidebar's foot; an old link still lands somewhere. */
export const settingsRedirect = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  beforeLoad: () => {
    // oxlint-disable-next-line typescript/only-throw-error -- how the router takes a redirect
    throw redirect({ to: '/' });
  },
});

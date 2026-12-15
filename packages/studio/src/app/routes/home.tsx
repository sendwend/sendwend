import { useQuery } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Breadcrumb } from '../../components/breadcrumb';
import { Stat } from '../../components/stat';
import { PageChrome } from '../page-chrome';
import { Performance } from '../performance';
import { Route as rootRoute } from './__root';

function Home() {
  const { config } = homeRoute.useRouteContext();
  const { t } = useTranslation();

  const { data: reports } = useQuery({
    queryKey: ['reports'],
    queryFn: async () => (await config.stats?.reports?.()) ?? [],
    enabled: config.stats?.reports !== undefined,
  });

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
  const count = (value: number) => (reports ? value.toLocaleString() : '—');
  const percent = (part: number, whole: number) =>
    reports && whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—';

  return (
    /* No scroll container of its own: the shell's content column is the only one. */
    <div className="flex-1 p-6">
      <PageChrome breadcrumb={<Breadcrumb items={[{ label: t('nav.home') }]} />} />
      {/* The page title as Sendwend's console draws it. */}
      <div className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">{t('home.title')}</h1>
        <p className="mt-1 max-w-2xl text-sm text-secondary">{t('home.subtitle')}</p>
      </div>

      {/* The funnel, five across from lg. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label={t('home.active')} value={count(totals.active)} hint={t('home.activeHint')} />
        <Stat label={t('home.entered')} value={count(totals.entered)} />
        <Stat label={t('home.delivered')} value={count(totals.delivered)} />
        <Stat
          label={t('home.openRate')}
          value={percent(totals.opened, totals.delivered)}
          {...(reports
            ? { hint: t('home.clicked', { rate: percent(totals.clicked, totals.delivered) }) }
            : {})}
        />
        <Stat
          label={t('home.converted')}
          value={count(totals.converted)}
          tone="good"
          {...(reports
            ? {
                hint: t('home.conversionHint', { rate: percent(totals.converted, totals.entered) }),
              }
            : {})}
        />
      </div>

      {config.stats?.performance !== undefined && <Performance source={config.stats.performance} />}
    </div>
  );
}

export const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: Home,
});

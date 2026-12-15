import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, createRoute, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../../components/card';
import { superellipse } from '../../components/corner-shape';
import { lastDays } from '../../components/date-range';
import { PeopleList } from '../../components/people-list';
import { ProfileDrawer } from '../../components/profile-drawer';
import { SeriesChart } from '../../components/series-chart';
import { Stat } from '../../components/stat';
import type { PeoplePage, Profile, SegmentTotals } from '../../config';
import { conditionText } from '../../utils/condition-text';
import { displayName } from '../../utils/label';
import { DEFAULT_RANGE, Trends, percent } from '../trends';
import { errorMessage } from './metrics';
import { collectSegments, segmentDetailRoute } from './segments';

const PAGE_SIZE = 25;

const number = (value: number) => value.toLocaleString();

const rate = (part: number, whole: number) => (whole > 0 ? part / whole : null);

/**
 * A segment's Overview: what it is and who relies on it, how many it holds and how many of those
 * can be reached, whether it is growing and how its members respond, then who is actually in it.
 * The numbers answer "is this condition matching the population I meant, and is it worth
 * messaging"; the list is how you check that by looking at real people.
 */
function SegmentOverview() {
  const { id } = segmentDetailRoute.useParams();
  const { config } = segmentDetailRoute.useRouteContext();
  const { t } = useTranslation();

  const navigate = useNavigate();
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Profile | undefined>(undefined);
  const hasMembers = config.stats?.people !== undefined || config.stats?.profiles !== undefined;
  /* A person's page needs a source that can look them up; without one, the drawer shows what the
     list already has. */
  const hasPage = config.stats?.person !== undefined || config.stats?.people !== undefined;

  const { data: reports } = useQuery({
    queryKey: ['segment-reports'],
    queryFn: async () => (await config.stats?.segments?.()) ?? [],
    enabled: config.stats?.segments !== undefined,
  });
  const report = reports?.find((row) => row.id === id);

  const source = config.stats?.segment;
  /* The trends below open on this same range and key, so the two share one request. */
  const range = lastDays(Number(DEFAULT_RANGE));
  const { data: stats } = useQuery({
    queryKey: ['segment', id, range.from, range.to],
    queryFn: async () => source?.(id, range),
    enabled: source !== undefined,
  });
  const now = stats?.now;
  const share = (part: number, whole: number) => {
    const value = rate(part, whole);
    return value === null ? '—' : percent(value);
  };

  const definition = config.segments.find((segment) => segment.id === id);
  const usedBy = useMemo(() => {
    const irs = Object.entries(config.workflows);
    const ids = collectSegments(
      irs.map(([, ir]) => ir),
      config.segments
    ).find((ref) => ref.id === id)?.usedBy;
    return irs.filter(([, ir]) => ids?.includes(ir.id) === true);
  }, [config, id]);

  /* The same people, columns and all, as the People page narrowed to this segment. A source without
     `people` still lists its members from `profiles`, with nothing in the columns it cannot fill. */
  const {
    data: members,
    isPending,
    isError,
    error,
  } = useQuery({
    queryKey: ['segment-members', id, page],
    queryFn: async (): Promise<PeoplePage> => {
      const query = { limit: PAGE_SIZE, offset: page * PAGE_SIZE };
      if (config.stats?.people !== undefined) return config.stats.people({ ...query, segment: id });
      const found = await config.stats?.profiles?.(id, query);
      return { people: found?.profiles ?? [], total: found?.total ?? 0 };
    },
    enabled: hasMembers,
    placeholderData: keepPreviousData,
  });

  const total = members?.total ?? 0;

  if (config.stats?.segments === undefined && source === undefined && !hasMembers) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <div
          className="max-w-md rounded-2xl border border-dashed border-border bg-card p-8 text-center"
          style={superellipse}
        >
          <p className="text-sm font-medium">{t('segments.noSource')}</p>
          <p className="mt-2 text-sm text-muted">{t('segments.noSourceHint')}</p>
        </div>
      </div>
    );
  }

  return (
    /* The drawer is fixed to the viewport, so it can sit outside the flow here
       while the page itself scrolls in the shell's one scrollport. */
    <>
      <div className="flex-1 space-y-8 px-6 pt-2 pb-6">
        <div className="space-y-3">
          <Card>
            <dl className="grid gap-x-6 gap-y-4 px-4 py-4 sm:px-5 md:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs text-secondary">{t('segments.definition')}</dt>
                <dd className="mt-1.5 font-mono text-sm wrap-anywhere">
                  {definition === undefined ? (
                    <span className="font-sans text-amber-700 dark:text-amber-300">
                      {t('segments.notDefined')}
                    </span>
                  ) : (
                    conditionText(definition.condition)
                  )}
                </dd>
                {definition?.meta?.description !== undefined && (
                  <dd className="mt-1 text-sm text-secondary">{definition.meta.description}</dd>
                )}
              </div>
              <div className="min-w-0">
                <dt className="text-xs text-secondary">{t('segments.usedBy')}</dt>
                <dd className="mt-1 flex flex-wrap gap-1.5">
                  {usedBy.length === 0 ? (
                    <span className="mt-0.5 text-sm text-secondary">{t('segments.unused')}</span>
                  ) : (
                    usedBy.map(([key, ir]) => (
                      <Link
                        key={key}
                        to="/workflows/$id/workflow"
                        params={{ id: key }}
                        className="rounded-md bg-selected px-2 py-1 text-xs font-medium text-secondary transition-colors outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30"
                      >
                        {displayName(ir.meta?.name, ir.id)}
                      </Link>
                    ))
                  )}
                </dd>
              </div>
            </dl>
          </Card>

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat
              label={t('segments.size')}
              value={now ? number(now.size) : report ? number(report.size) : '—'}
              {...(now
                ? { hint: t('segments.ofEveryone', { rate: share(now.size, now.everyone) }) }
                : {})}
            />
            {source !== undefined && (
              <>
                <Stat
                  label={t('segments.reachable')}
                  value={now ? number(now.reachable) : '—'}
                  {...(now
                    ? { hint: t('segments.ofMembers', { rate: share(now.reachable, now.size) }) }
                    : {})}
                />
                <Stat
                  label={t('segments.active')}
                  value={now ? number(now.active) : '—'}
                  {...(now
                    ? { hint: t('segments.ofMembers', { rate: share(now.active, now.size) }) }
                    : {})}
                />
                <Stat
                  label={t('segments.optedOut')}
                  value={now ? number(now.optedOut) : '—'}
                  {...(now
                    ? { hint: t('segments.ofMembers', { rate: share(now.optedOut, now.size) }) }
                    : {})}
                />
              </>
            )}
          </div>
        </div>

        {source !== undefined ? (
          <Trends<SegmentTotals>
            key={id}
            title={t('segments.trends')}
            subtitle={t('segments.trendsHint')}
            queryKey={['segment', id]}
            source={(over) => source(id, over)}
            columns={4}
            cards={[
              { label: t('segments.size'), read: (row) => row.size, floating: true },
              { label: t('segments.joined'), read: (row) => row.joined },
              { label: t('segments.delivered'), read: (row) => row.delivered },
              {
                label: t('segments.openRate'),
                read: (row) => rate(row.opened, row.delivered),
                format: percent,
              },
            ]}
          />
        ) : (
          /* An older source reports a size per day and nothing else. */
          report?.series !== undefined &&
          report.series.length > 1 && (
            <Card className="p-5">
              <h2 className="mb-4 text-sm font-semibold">{t('segments.overTime')}</h2>
              <SeriesChart values={report.series} ariaLabel={t('segments.overTime')} />
            </Card>
          )
        )}

        {hasMembers && (
          <PeopleList
            title={t('segments.members')}
            people={members?.people}
            total={total}
            page={page}
            pageSize={PAGE_SIZE}
            empty={
              isError
                ? t('common.failed', { message: errorMessage(error) })
                : isPending
                  ? t('common.loading')
                  : t('segments.noProfiles')
            }
            onPage={setPage}
            onOpen={(person) => {
              if (hasPage) void navigate({ to: '/people/$id', params: { id: person.id } });
              else setSelected(person);
            }}
          />
        )}
      </div>

      <ProfileDrawer profile={selected} onClose={() => setSelected(undefined)} />
    </>
  );
}

export const segmentOverviewRoute = createRoute({
  getParentRoute: () => segmentDetailRoute,
  path: '/',
  component: SegmentOverview,
});

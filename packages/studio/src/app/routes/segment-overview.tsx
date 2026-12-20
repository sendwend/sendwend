import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, createRoute, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../../components/card';
import { lastDays } from '../../components/date-range';
import { PeopleList } from '../../components/people-list';
import { ProfileDrawer } from '../../components/profile-drawer';
import { SeriesChart } from '../../components/series-chart';
import { Stat } from '../../components/stat';
import type { PeoplePage, Profile, SegmentTotals } from '../../config';
import { conditionText } from '../../utils/condition-text';
import { displayName } from '../../utils/label';
import { LoadError, Missing, Retry, SourceNotice } from '../empty';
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
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Profile | undefined>(undefined);
  const hasMembers = config.stats?.people !== undefined || config.stats?.profiles !== undefined;
  /* A person's page needs a source that can look them up; without one, the drawer shows what the
     list already has. */
  const hasPage = config.stats?.person !== undefined || config.stats?.people !== undefined;

  const reportsQuery = useQuery({
    queryKey: ['segment-reports'],
    queryFn: async () => (await config.stats?.segments?.()) ?? [],
    enabled: config.stats?.segments !== undefined,
  });
  const report = reportsQuery.data?.find((row) => row.id === id);

  const source = config.stats?.segment;
  /* The trends below open on this same range and key, so the two share one request. */
  const range = lastDays(Number(DEFAULT_RANGE));
  const statsQuery = useQuery({
    queryKey: ['segment', id, range.from, range.to],
    queryFn: async () => source?.(id, range),
    enabled: source !== undefined,
  });
  const now = statsQuery.data?.now;
  const share = (part: number, whole: number) => {
    const value = rate(part, whole);
    return value === null ? '—' : percent(value);
  };

  const ofMembers = (part: number, size: number) =>
    size === 0 ? t('segments.noMembersYet') : t('segments.ofMembers', { rate: share(part, size) });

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
  const readMembers = async (at: number): Promise<PeoplePage> => {
    const query = { limit: PAGE_SIZE, offset: at * PAGE_SIZE };
    if (config.stats?.people !== undefined) return config.stats.people({ ...query, segment: id });
    const found = await config.stats?.profiles?.(id, query);
    return { people: found?.profiles ?? [], total: found?.total ?? 0 };
  };
  const membersQuery = useQuery({
    queryKey: ['segment-members', id, page],
    queryFn: () => readMembers(page),
    enabled: hasMembers,
    /* The page before, while the next one loads; never another segment's members. */
    placeholderData: (previous, query) => (query?.queryKey[1] === id ? previous : undefined),
  });

  const members = membersQuery.data;
  const total = members?.total ?? 0;

  /* The next page fetched as soon as this one is in, so paging on shows it at once. */
  const hasNext = (page + 1) * PAGE_SIZE < total;
  useEffect(() => {
    if (!hasMembers || !hasNext) return;
    queryClient
      .query({ queryKey: ['segment-members', id, page + 1], queryFn: () => readMembers(page + 1) })
      .catch(() => {});
  }, [hasMembers, hasNext, id, page, queryClient]);

  /*
   * Neither in the code nor used by it. The source may still hold it, deployed from elsewhere (a
   * person's page links to those), so it is missing only once the source has not heard of it either.
   */
  const inCode = definition !== undefined || usedBy.length > 0;
  const queries = [reportsQuery, statsQuery, membersQuery];
  const held = report !== undefined || (now?.size ?? 0) > 0 || total > 0;
  if (!inCode && !held && queries.some((query) => query.isLoading)) {
    return (
      <p role="status" className="px-6 pt-2 text-sm text-muted">
        {t('common.loading')}
      </p>
    );
  }
  if (!inCode && !held && !queries.some((query) => query.isError)) {
    return (
      <Missing title={t('segments.notFound', { id })} to="/segments" back={t('segments.backTo')}>
        {t('segments.notFoundHint')}
      </Missing>
    );
  }

  /* The four figures come from `segment`; an older source has the size alone, from `segments`. */
  const numbersQuery = source === undefined ? reportsQuery : statsQuery;
  const unconnected = config.stats?.segments === undefined && source === undefined && !hasMembers;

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

          {unconnected && (
            <SourceNotice
              stats={config.stats}
              functions={['segment', 'people']}
              title={t('segments.noSource')}
            />
          )}
          {numbersQuery.isError && (
            <LoadError title={t('segments.numbersFailed')} query={numbersQuery} />
          )}
          {!unconnected && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat
                label={t('segments.size')}
                value={now ? number(now.size) : report ? number(report.size) : '—'}
                {...(now
                  ? {
                      hint:
                        now.everyone === 0
                          ? t('segments.noMembersYet')
                          : t('segments.ofEveryone', { rate: share(now.size, now.everyone) }),
                    }
                  : {})}
              />
              {source !== undefined && (
                <>
                  <Stat
                    label={t('segments.reachable')}
                    value={now ? number(now.reachable) : '—'}
                    {...(now ? { hint: ofMembers(now.reachable, now.size) } : {})}
                  />
                  <Stat
                    label={t('segments.active')}
                    value={now ? number(now.active) : '—'}
                    {...(now ? { hint: ofMembers(now.active, now.size) } : {})}
                  />
                  <Stat
                    label={t('segments.optedOut')}
                    value={now ? number(now.optedOut) : '—'}
                    {...(now ? { hint: ofMembers(now.optedOut, now.size) } : {})}
                  />
                </>
              )}
            </div>
          )}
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
                none: t('metrics.nothingDelivered'),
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
              membersQuery.isError ? (
                <div className="flex flex-col items-center gap-3">
                  <p role="alert">
                    {t('common.failed', { message: errorMessage(membersQuery.error) })}
                  </p>
                  <Retry query={membersQuery} />
                </div>
              ) : membersQuery.isPending ? (
                t('common.loading')
              ) : (
                t('segments.noProfiles')
              )
            }
            onPage={setPage}
            onPastEnd={(last) => {
              setPage(last);
              void queryClient.invalidateQueries({ queryKey: ['segment-members', id] });
            }}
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

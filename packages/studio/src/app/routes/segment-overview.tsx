import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createRoute, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { superellipse } from '../../components/corner-shape';
import { PeopleList } from '../../components/people-list';
import { ProfileDrawer } from '../../components/profile-drawer';
import { SeriesChart } from '../../components/series-chart';
import type { PeoplePage, Profile } from '../../config';
import { segmentDetailRoute } from './segments';

const PAGE_SIZE = 25;

const number = (value: number) => value.toLocaleString();

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card px-4 py-3" style={superellipse}>
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

/**
 * A segment's Overview: how big it is and how that has moved, then who is
 * actually in it. The chart answers "is this condition matching the population
 * I meant"; the table is how you check that by looking at real people.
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

  /* The same people, columns and all, as the People page narrowed to this segment. A source without
     `people` still lists its members from `profiles`, with nothing in the columns it cannot fill. */
  const { data: members, isPending } = useQuery({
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

  const series = report?.series ?? [];
  const first = series.at(0);
  const last = series.at(-1);
  const change =
    first !== undefined && last !== undefined && first !== 0
      ? ((last - first) / first) * 100
      : undefined;

  const total = members?.total ?? 0;

  if (config.stats?.segments === undefined && !hasMembers) {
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
      <div className="flex-1 p-6">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <Stat label={t('segments.size')} value={report ? number(report.size) : '—'} />
          <Stat
            label={t('segments.change')}
            value={change === undefined ? '—' : `${change >= 0 ? '+' : ''}${change.toFixed(1)}%`}
          />
          <Stat label={t('segments.profiles')} value={total > 0 ? number(total) : '—'} />
        </div>

        <section className="mt-6 rounded-2xl border border-border bg-card p-5" style={superellipse}>
          <h2 className="text-sm font-semibold">{t('segments.overTime')}</h2>
          {series.length > 1 ? (
            <div className="mt-4">
              <SeriesChart values={series} ariaLabel={t('segments.overTime')} />
            </div>
          ) : (
            <p className="mt-6 text-sm text-muted">{t('segments.noData')}</p>
          )}
        </section>

        {hasMembers && (
          <div className="mt-6">
            <PeopleList
              title={t('segments.members')}
              people={members?.people}
              total={total}
              page={page}
              pageSize={PAGE_SIZE}
              empty={isPending ? t('common.loading') : t('segments.noProfiles')}
              onPage={setPage}
              onOpen={(person) => {
                if (hasPage) void navigate({ to: '/people/$id', params: { id: person.id } });
                else setSelected(person);
              }}
            />
          </div>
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

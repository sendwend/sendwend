import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createRoute, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchInput } from '../../components/input/search-input';
import { PeopleList } from '../../components/people-list';
import { Select } from '../../components/select';
import { PageHeader } from '../page-header';
import { Route as rootRoute } from './__root';
import { collectSegments } from './segments';

const PAGE_SIZE = 50;
/** The select's value for "every segment"; segment ids never start with a colon. */
const ALL = ':all';

/**
 * Everyone the stats source knows, after Sendwend's console People page: a table from
 * `md` up, a compact list on a phone, a page at a time. Search and the segment filter sit at the
 * title's right. A row opens the person's page.
 */
function People() {
  const { config } = peopleRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [segment, setSegment] = useState(ALL);
  const [page, setPage] = useState(0);
  const navigate = useNavigate();
  const open = (id: string) => void navigate({ to: '/people/$id', params: { id } });

  const segmentOptions = useMemo(
    () => [
      { value: ALL, label: t('people.allSegments') },
      ...collectSegments(Object.values(config.workflows), config.segments).map(({ id }) => ({
        value: id,
        label: config.segments.find((segment) => segment.id === id)?.meta?.name ?? id,
      })),
    ],
    [config, t]
  );

  const search = query.trim();
  const { data, isPending } = useQuery({
    queryKey: ['people', search, segment, page],
    queryFn: async () =>
      (await config.stats?.people?.({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        ...(search !== '' ? { search } : {}),
        ...(segment !== ALL ? { segment } : {}),
      })) ?? { people: [], total: 0 },
    enabled: config.stats?.people !== undefined,
    placeholderData: keepPreviousData,
  });

  const number = (value: number) => value.toLocaleString(i18n.language);
  const total = data?.total ?? 0;

  return (
    <div className="flex-1">
      <PageHeader
        title={t('people.title')}
        description={
          config.stats?.people === undefined
            ? t('people.noSource')
            : t('people.description', { count: total, total: number(total) })
        }
      >
        <SearchInput
          className="sm:flex-1 lg:w-72 lg:flex-none"
          placeholder={t('people.searchPlaceholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
          }}
        />
        <Select
          size="sm"
          className="sm:w-44"
          options={segmentOptions}
          value={segment}
          onChange={(value) => {
            setSegment(value);
            setPage(0);
          }}
        />
      </PageHeader>
      <div className="px-6 pb-6">
        {config.stats?.people !== undefined && (
          <PeopleList
            people={data?.people}
            total={total}
            page={page}
            pageSize={PAGE_SIZE}
            empty={isPending ? t('common.loading') : t('people.empty')}
            onPage={setPage}
            onOpen={(person) => open(person.id)}
          />
        )}
      </div>
    </div>
  );
}

export const peopleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/people',
  component: People,
});

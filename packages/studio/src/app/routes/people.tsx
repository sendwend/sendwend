import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createRoute, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/button';
import { SearchInput } from '../../components/input/search-input';
import { PersonItem, PersonRow } from '../../components/person-item';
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
  const lastPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
  const people = data?.people ?? [];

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
          <div className="min-w-0 overflow-hidden rounded-2xl border border-transparent bg-card ring-1 ring-edge">
            {people.length === 0 ? (
              <div className="px-5 py-10 text-center text-sm text-secondary">
                {isPending ? t('common.loading') : t('people.empty')}
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full text-sm">
                    <thead className="text-left text-xs text-secondary">
                      <tr className="border-b">
                        <th className="px-5 py-2 font-medium">{t('people.columns.person')}</th>
                        <th className="px-3 py-2 font-medium">{t('people.columns.lastSeen')}</th>
                        <th className="px-3 py-2 text-right font-medium">
                          {t('people.columns.journeys')}
                        </th>
                        <th className="px-3 py-2 text-right font-medium">
                          {t('people.columns.messages')}
                        </th>
                        <th className="px-3 py-2 font-medium">{t('people.columns.optedOut')}</th>
                        <th className="px-5 py-2 font-medium">{t('people.columns.status')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {people.map((person) => (
                        <PersonRow key={person.id} person={person} onOpen={() => open(person.id)} />
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="divide-y md:hidden">
                  {people.map((person) => (
                    <PersonItem key={person.id} person={person} onOpen={() => open(person.id)} />
                  ))}
                </ul>
              </>
            )}
            <div className="flex items-center justify-between gap-3 border-t px-5 py-2.5 text-xs text-secondary">
              <span className="tabular-nums">
                {t('people.showing', {
                  from: number(total === 0 ? 0 : page * PAGE_SIZE + 1),
                  to: number(Math.min((page + 1) * PAGE_SIZE, total)),
                  total: number(total),
                })}
              </span>
              {total > PAGE_SIZE && (
                <div className="flex gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={page === 0}
                    onClick={() => setPage((current) => current - 1)}
                  >
                    {t('common.previous')}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={page >= lastPage}
                    onClick={() => setPage((current) => current + 1)}
                  >
                    {t('common.next')}
                  </Button>
                </div>
              )}
            </div>
          </div>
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

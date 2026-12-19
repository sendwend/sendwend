import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { createRoute, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchInput } from '../../components/input/search-input';
import { PeopleList } from '../../components/people-list';
import { Select } from '../../components/select';
import { EMAIL_SUBSCRIPTION_STATUSES, type EmailSubscriptionStatus } from '../../config';
import { ImportPeople, LoadError, LoadFailure, MissingSource, NoMatches } from '../empty';
import { PageHeader } from '../page-header';
import { useDebounced } from '../use-debounced';
import { Route as rootRoute } from './__root';
import { collectSegments } from './segments';

const PAGE_SIZE = 50;
/** The select's value for "every segment"; segment ids never start with a colon. */
const ALL = ':all';

/**
 * Everyone the stats source knows, after Sendwend's console People page: a table from
 * `md` up, a compact list on a phone, the next page read as the list's end scrolls into view. Search, the segment filter and the unsubscribe status filter sit under
 * the title, above the list. A row opens the person's page.
 */
function People() {
  const { config } = peopleRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [segment, setSegment] = useState(ALL);
  const [emailStatus, setEmailStatus] = useState<EmailSubscriptionStatus | typeof ALL>(ALL);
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
  const emailStatusOptions = useMemo(
    () => [
      { value: ALL, label: t('people.emailStatus.all') },
      ...EMAIL_SUBSCRIPTION_STATUSES.map((status) => ({
        value: status,
        label: t(`people.emailStatus.${status}`),
      })),
    ],
    [t]
  );

  const search = useDebounced(query.trim());
  const peopleQuery = useInfiniteQuery({
    queryKey: ['people', search, segment, emailStatus],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      (await config.stats?.people?.({
        limit: PAGE_SIZE,
        offset: pageParam,
        ...(search !== '' ? { search } : {}),
        ...(segment !== ALL ? { segment } : {}),
        ...(emailStatus !== ALL ? { emailStatus } : {}),
      })) ?? { people: [], total: 0 },
    /* The page param is the offset: read on from the rows read so far while the total says there
       are more. Counting rows, not pages, keeps a source that answers fewer than asked going. */
    getNextPageParam: (last, _pages, offset) =>
      last.people.length > 0 && offset + last.people.length < last.total
        ? offset + last.people.length
        : undefined,
    enabled: config.stats?.people !== undefined,
    placeholderData: keepPreviousData,
  });

  const { isError } = peopleQuery;
  /* Every page read so far, as one list. Someone who moved up a page between reads would show
     twice; they show once, where they were first read. */
  const data = useMemo(() => {
    const pages = peopleQuery.data?.pages;
    if (pages === undefined) return undefined;
    const seen = new Set<string>();
    const people = pages
      .flatMap((page) => page.people)
      .filter((person) => !seen.has(person.id) && (seen.add(person.id), true));
    return { people, total: pages[pages.length - 1]?.total ?? 0 };
  }, [peopleQuery.data]);

  const number = (value: number) => value.toLocaleString(i18n.language);
  const total = data?.total ?? 0;
  /* A source that ignores the filter answers people without a status: say so, never imply it held. */
  const unsupported =
    emailStatus !== ALL && (data?.people ?? []).some((person) => !person.emailSubscription);

  const clear = () => {
    setQuery('');
    setSegment(ALL);
    setEmailStatus(ALL);
  };
  const narrowed = query.trim() !== '' || segment !== ALL || emailStatus !== ALL;
  /* The answer to what is typed and picked now: not the one before it, kept on show meanwhile. */
  const settled = data !== undefined && !peopleQuery.isPlaceholderData && search === query.trim();
  const nobody = settled && total === 0 && !isError;

  if (config.stats?.people === undefined) {
    return (
      <div className="flex-1">
        <PageHeader title={t('people.title')} />
        <div className="px-6 pb-6">
          <MissingSource
            stats={config.stats}
            functions={['people']}
            title={t('people.noSource')}
            withPeople
          />
        </div>
      </div>
    );
  }
  /* Nobody at all: nothing to search or to narrow yet. */
  if (nobody && !narrowed) {
    return (
      <div className="flex-1">
        <PageHeader title={t('people.title')} description={t('people.nobody')} />
        <div className="px-6 pb-6">
          <ImportPeople />
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1">
      <PageHeader
        title={t('people.title')}
        description={
          data === undefined || (isError && total === 0)
            ? undefined
            : total === 0
              ? t('people.nobody')
              : t('people.description', { count: total, total: number(total) })
        }
      >
        <SearchInput
          size="md"
          className="sm:flex-1"
          placeholder={t('people.searchPlaceholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <Select
          className="sm:w-56"
          aria-label={t('people.segmentFilter')}
          options={segmentOptions}
          value={segment}
          onChange={(value) => {
            setSegment(value);
          }}
        />
        <Select
          className="sm:w-56"
          aria-label={t('people.emailStatusFilter')}
          options={emailStatusOptions}
          value={emailStatus}
          onChange={(value) => {
            setEmailStatus(value as EmailSubscriptionStatus | typeof ALL);
          }}
        />
      </PageHeader>
      <div className="px-6 pb-6">
        {emailStatus !== ALL && (
          <p className="mb-3 text-sm text-secondary" data-testid="email-status-hint">
            {unsupported
              ? t('people.emailStatus.unsupported')
              : t(`people.emailStatus.hint.${emailStatus}`)}
          </p>
        )}
        {/* A refresh that failed: the people read before stay. */}
        {isError && total > 0 && (
          <LoadError title={t('people.failed')} query={peopleQuery} className="mb-3" />
        )}
        {isError && total === 0 ? (
          <LoadFailure title={t('people.failed')} query={peopleQuery} />
        ) : nobody ? (
          <NoMatches
            title={
              query.trim() === ''
                ? t('people.noneFiltered')
                : t('people.noMatches', { query: query.trim() })
            }
            searched={query.trim() !== ''}
            filters
            onClear={clear}
          />
        ) : (
          <PeopleList
            people={data?.people}
            total={total}
            page={0}
            pageSize={PAGE_SIZE}
            empty={t(settled ? 'people.emptyPage' : 'common.loading')}
            onPage={() => {}}
            more={{
              /* Not after a page failed: the error and its Retry say so, and scrolling would only
                 ask again and again. Load more stays for another try. */
              has: peopleQuery.hasNextPage && !peopleQuery.isPlaceholderData,
              auto: !peopleQuery.isFetchNextPageError,
              loading: peopleQuery.isFetchingNextPage,
              load: () => void peopleQuery.fetchNextPage(),
            }}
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

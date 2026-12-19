import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createRoute, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchInput } from '../../components/input/search-input';
import { PeopleList } from '../../components/people-list';
import { Select } from '../../components/select';
import { EMAIL_SUBSCRIPTION_STATUSES, type EmailSubscriptionStatus } from '../../config';
import { PageHeader } from '../page-header';
import { useDebounced } from '../use-debounced';
import { Route as rootRoute } from './__root';
import { errorMessage } from './metrics';
import { collectSegments } from './segments';

const PAGE_SIZE = 50;
/** The select's value for "every segment"; segment ids never start with a colon. */
const ALL = ':all';

/**
 * Everyone the stats source knows, after Sendwend's console People page: a table from
 * `md` up, a compact list on a phone, a page at a time. Search, the segment filter and the unsubscribe status filter sit under
 * the title, above the list. A row opens the person's page.
 */
function People() {
  const { config } = peopleRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [segment, setSegment] = useState(ALL);
  const [emailStatus, setEmailStatus] = useState<EmailSubscriptionStatus | typeof ALL>(ALL);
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
  const { data, isPending, isError, error } = useQuery({
    queryKey: ['people', search, segment, emailStatus, page],
    queryFn: async () =>
      (await config.stats?.people?.({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        ...(search !== '' ? { search } : {}),
        ...(segment !== ALL ? { segment } : {}),
        ...(emailStatus !== ALL ? { emailStatus } : {}),
      })) ?? { people: [], total: 0 },
    enabled: config.stats?.people !== undefined,
    placeholderData: keepPreviousData,
  });

  const number = (value: number) => value.toLocaleString(i18n.language);
  const total = data?.total ?? 0;
  /* A source that ignores the filter answers people without a status: say so, never imply it held. */
  const unsupported =
    emailStatus !== ALL && (data?.people ?? []).some((person) => !person.emailSubscription);

  return (
    <div className="flex-1">
      <PageHeader
        title={t('people.title')}
        description={
          config.stats?.people === undefined
            ? t('people.noSource')
            : isError
              ? undefined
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
            setPage(0);
          }}
        />
        <Select
          className="sm:w-56"
          aria-label={t('people.segmentFilter')}
          options={segmentOptions}
          value={segment}
          onChange={(value) => {
            setSegment(value);
            setPage(0);
          }}
        />
        <Select
          className="sm:w-56"
          aria-label={t('people.emailStatusFilter')}
          options={emailStatusOptions}
          value={emailStatus}
          onChange={(value) => {
            setEmailStatus(value as EmailSubscriptionStatus | typeof ALL);
            setPage(0);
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
        {config.stats?.people !== undefined && (
          <PeopleList
            people={data?.people}
            total={total}
            page={page}
            pageSize={PAGE_SIZE}
            empty={
              isError
                ? t('common.failed', { message: errorMessage(error) })
                : isPending
                  ? t('common.loading')
                  : t('people.empty')
            }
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

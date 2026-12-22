import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, createRoute, useNavigate } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/button';
import { Card, CardHeader } from '../../components/card';
import { SearchInput } from '../../components/input/search-input';
import { ContentView } from '../../components/message-log/content-view';
import { groupByDay } from '../../components/message-log/group-by-day';
import { MessageTable } from '../../components/message-log/message-table';
import { StatusBadge } from '../../components/message-log/row';
import { useNextPage } from '../../components/people-list';
import { Select } from '../../components/select';
import {
  MESSAGE_LOG_STATUSES,
  type MessageDetail,
  type MessageLogChannel,
  type MessageLogStatus,
  searchWords,
} from '../../config';
import { LoadError, LoadFailure, Missing, MissingSource, NoMatches } from '../empty';
import { PageHeader } from '../page-header';
import { useDebounced } from '../use-debounced';
import { Route as rootRoute } from './__root';

const PAGE_SIZE = 50;
/** The selects' value for "every channel" / "every status". */
const ALL = 'all';

/**
 * The list's search and filters as last shown, so the way back from a copy returns to them even
 * when the copy was reached by a link rather than by Back.
 */
let lastListSearch: MessagesSearch = {};

/** The search params without the ones cleared, so the address shows only what narrows the list. */
const drop = (search: MessagesSearch): MessagesSearch =>
  Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined)
  ) as MessagesSearch;

/**
 * Every copy the engine sent to a person, newest first: what it was about, who it went to, how it
 * ended. Search matches every word against the person, the address, the subject or push text, the
 * template, the workflow and the ids; a row opens the
 * copy with what it said.
 */
function Messages() {
  const { config } = messagesRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const params = messagesRoute.useSearch();
  useEffect(() => {
    lastListSearch = params;
  }, [params]);
  const channel = params.channel ?? ALL;
  const status = params.status ?? ALL;
  /* The box answers each keystroke; the address takes the text once typing pauses. */
  const [query, setQuery] = useState(params.q ?? '');
  const setParams = (next: MessagesSearch) =>
    void navigate({ to: '/messages', search: drop({ ...params, ...next }), replace: true });
  const setChannel = (value: MessageLogChannel | typeof ALL) =>
    setParams({ channel: value === ALL ? undefined : value });
  const setStatus = (value: MessageLogStatus | typeof ALL) =>
    setParams({ status: value === ALL ? undefined : value });

  const channelOptions = useMemo(
    () => [
      { value: ALL, label: t('messages.channel.all') },
      { value: 'email', label: t('messages.channel.email') },
      { value: 'push', label: t('messages.channel.push') },
    ],
    [t]
  );
  const statusOptions = useMemo(
    () => [
      { value: ALL, label: t('messages.status.all') },
      ...MESSAGE_LOG_STATUSES.map((value) => ({ value, label: t(`messages.status.${value}`) })),
    ],
    [t]
  );

  const search = useDebounced(query.trim());
  const shownQ = params.q ?? '';
  /* The text this page last put in the address: anything else there came from outside. */
  const [followed, setFollowed] = useState(shownQ);
  if (shownQ !== followed) {
    /*
     * The address changed. When it is not what the box asked for, a link to the list (the
     * sidebar, a shared address) set the search, and the box follows it.
     */
    setFollowed(shownQ);
    if (shownQ !== search) setQuery(shownQ);
  }
  useEffect(() => {
    if (shownQ === search || search !== query.trim()) return;
    void navigate({
      to: '/messages',
      search: drop({ ...params, q: search === '' ? undefined : search }),
      replace: true,
    });
  }, [search, query, shownQ, navigate, params]);
  const words = useMemo(() => searchWords(search), [search]);
  const logQuery = useInfiniteQuery({
    queryKey: ['messageLog', search, channel, status],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      (await config.stats?.messageLog?.({
        limit: PAGE_SIZE,
        offset: pageParam,
        ...(search !== '' ? { search } : {}),
        ...(channel !== ALL ? { channel } : {}),
        ...(status !== ALL ? { status } : {}),
      })) ?? { messages: [], total: 0 },
    getNextPageParam: (last, _pages, offset) =>
      last.messages.length > 0 && offset + last.messages.length < last.total
        ? offset + last.messages.length
        : undefined,
    enabled: config.stats?.messageLog !== undefined,
    placeholderData: keepPreviousData,
  });

  const data = useMemo(() => {
    const pages = logQuery.data?.pages;
    if (pages === undefined) return undefined;
    const seen = new Set<string>();
    const messages = pages
      .flatMap((page) => page.messages)
      .filter((entry) => !seen.has(entry.id) && (seen.add(entry.id), true));
    return { messages, total: pages[pages.length - 1]?.total ?? 0 };
  }, [logQuery.data]);

  const more = {
    has: logQuery.hasNextPage && !logQuery.isPlaceholderData,
    auto: !logQuery.isFetchNextPageError,
    loading: logQuery.isFetchingNextPage,
    load: () => void logQuery.fetchNextPage(),
  };
  const sentinel = useNextPage(more);

  const number = (value: number) => value.toLocaleString(i18n.language);
  const total = data?.total ?? 0;
  const rows = data?.messages ?? [];
  const days = useMemo(
    () =>
      groupByDay(
        rows,
        { today: t('messages.today'), yesterday: t('messages.yesterday') },
        i18n.language
      ),
    [rows, t, i18n.language]
  );
  const narrowed = query.trim() !== '' || channel !== ALL || status !== ALL;
  const settled = data !== undefined && !logQuery.isPlaceholderData && search === query.trim();
  const none = settled && total === 0 && !logQuery.isError;
  const open = (id: string) => void navigate({ to: '/messages/$id', params: { id } });
  const clear = () => {
    setQuery('');
    setParams({ channel: undefined, status: undefined });
  };

  if (config.stats?.messageLog === undefined) {
    return (
      <div className="flex-1">
        <PageHeader title={t('messages.title')} />
        <div className="px-6 pb-6">
          <MissingSource
            stats={config.stats}
            functions={['messageLog', 'message']}
            title={t('messages.noSource')}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1">
      <PageHeader
        title={t('messages.title')}
        description={
          data === undefined || (logQuery.isError && total === 0)
            ? undefined
            : total === 0
              ? t('messages.none')
              : narrowed
                ? t('messages.matching', { count: total, total: number(total) })
                : t('messages.description', { count: total, total: number(total) })
        }
      >
        <SearchInput
          size="md"
          className="sm:flex-1"
          placeholder={t('messages.searchPlaceholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <Select
          className="sm:w-44"
          aria-label={t('messages.channelFilter')}
          options={channelOptions}
          value={channel}
          onChange={(value) => {
            setChannel(value as MessageLogChannel | typeof ALL);
          }}
        />
        <Select
          className="sm:w-44"
          aria-label={t('messages.statusFilter')}
          options={statusOptions}
          value={status}
          onChange={(value) => {
            setStatus(value as MessageLogStatus | typeof ALL);
          }}
        />
      </PageHeader>
      <div className="px-6 pb-6">
        {logQuery.isError && total > 0 && (
          <LoadError title={t('messages.failed')} query={logQuery} className="mb-3" />
        )}
        {logQuery.isError && total === 0 ? (
          <LoadFailure title={t('messages.failed')} query={logQuery} />
        ) : none ? (
          narrowed ? (
            <NoMatches
              title={
                query.trim() === ''
                  ? t('messages.noneFiltered')
                  : t('messages.noMatches', { query: query.trim() })
              }
              searched={query.trim() !== ''}
              filters
              onClear={clear}
            />
          ) : (
            <Card className="px-5 py-10 text-center text-sm text-secondary">
              {t('messages.empty')}
            </Card>
          )
        ) : (
          <div
            className="min-w-0 overflow-hidden rounded-2xl border border-transparent bg-card ring-1 ring-edge"
            data-testid="message-log"
          >
            {rows.length === 0 ? (
              <div className="px-5 py-10 text-center text-sm text-secondary">
                {t('common.loading')}
              </div>
            ) : (
              <MessageTable days={days} words={words} onOpen={open} />
            )}
            {rows.length > 0 && <div ref={sentinel} aria-hidden />}
            {total > 0 && (
              <div className="flex items-center justify-between gap-3 border-t px-5 py-2.5 text-xs text-secondary">
                <span className="tabular-nums">
                  {t('people.showing', {
                    from: number(rows.length === 0 ? 0 : 1),
                    to: number(rows.length),
                    total: number(total),
                  })}
                </span>
                {more.has && (
                  <Button size="xs" variant="outline" disabled={more.loading} onClick={more.load}>
                    {more.loading ? t('common.loading') : t('common.loadMore')}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** One copy: what became of it on the left, what it said beside it. */
function MessagePage() {
  const { id } = messageRoute.useParams();
  const { config } = messageRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const known = config.stats?.message !== undefined;
  const detailQuery = useQuery({
    queryKey: ['message', id],
    queryFn: async (): Promise<MessageDetail | null> => (await config.stats?.message?.(id)) ?? null,
    enabled: known,
  });
  const message = detailQuery.data;
  const when = (iso: string | null) =>
    iso === null ? null : new Date(iso).toLocaleString(i18n.language);
  const parent = {
    label: t('messages.title'),
    to: '/messages' as const,
    search: lastListSearch as Record<string, string>,
  };

  if (message === null && !detailQuery.isError) {
    return (
      <div className="flex-1">
        <PageHeader parent={parent} title={t('messages.one')} />
        <Missing title={t('messages.notFound')} to="/messages" back={t('messages.backTo')}>
          {t('messages.notFoundHint')}
        </Missing>
      </div>
    );
  }

  const facts: [string, ReactNode][] =
    message === null || message === undefined
      ? []
      : [
          [t('messages.fields.status'), <StatusBadge key="s" entry={message} />],
          [t('messages.fields.reason'), message.reason],
          [
            t('messages.fields.person'),
            <Link
              key="p"
              to="/people/$id"
              params={{ id: message.person }}
              className="text-accent-text hover:underline"
            >
              {message.personName ?? message.person}
            </Link>,
          ],
          [t('messages.fields.to'), message.recipient],
          [t('messages.fields.channel'), message.channel],
          [t('messages.fields.template'), message.template],
          [
            t('messages.fields.workflow'),
            // A `$` name is no workflow (`$transactional`: sent by API), so it has no page
            message.workflow.startsWith('$') ? (
              message.workflowName
            ) : (
              <Link
                key="w"
                to="/workflows/$id"
                params={{ id: message.workflow }}
                className="text-accent-text hover:underline"
              >
                {message.workflowName}
              </Link>
            ),
          ],
          [t('messages.fields.step'), message.nodeId],
          [
            t('messages.fields.topic'),
            message.topic ??
              (message.channel === 'email' || message.channel.startsWith('push')
                ? t('messages.transactional')
                : null),
          ],
          [t('messages.fields.sent'), when(message.at)],
          [t('messages.fields.delivered'), when(message.deliveredAt)],
          [t('messages.fields.opened'), when(message.openedAt)],
          [t('messages.fields.clicked'), when(message.clickedAt)],
          [t('messages.fields.unsubscribed'), when(message.unsubscribedAt)],
          [t('messages.fields.provider'), message.providerMessageId],
          [t('messages.fields.id'), message.id],
        ];

  return (
    <div className="flex-1">
      <PageHeader
        parent={parent}
        title={message?.title ?? message?.template ?? t('messages.one')}
      />
      <div className="px-6 pt-2 pb-6">
        {!known ? (
          <MissingSource
            stats={config.stats}
            functions={['message']}
            title={t('messages.noSource')}
          />
        ) : !message && detailQuery.isError ? (
          <LoadFailure title={t('messages.oneFailed')} query={detailQuery} />
        ) : !message ? (
          <Card className="px-5 py-10 text-center text-sm text-secondary">
            {t('common.loading')}
          </Card>
        ) : (
          <div className="flex max-w-4xl flex-col gap-6">
            <Card>
              <CardHeader title={t('messages.delivery')} />
              <dl
                className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 px-4 py-3 text-sm sm:px-5 md:grid-cols-[max-content_minmax(0,1fr)_max-content_minmax(0,1fr)] md:gap-x-6"
                data-testid="message-facts"
              >
                {facts
                  .filter(([, value]) => value !== null && value !== undefined && value !== '')
                  .map(([label, value]) => (
                    <div key={label} className="col-span-2 grid grid-cols-subgrid">
                      <dt className="whitespace-nowrap text-secondary">{label}</dt>
                      <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
                    </div>
                  ))}
              </dl>
            </Card>
            <Card className="overflow-hidden">
              <CardHeader
                title={t('messages.content')}
                description={message.content === null ? undefined : t('messages.contentHint')}
              />
              {message.content === null ? (
                <div className="flex items-start gap-2 px-4 py-6 text-sm text-secondary sm:px-5">
                  <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <p>
                    {message.status === 'skipped'
                      ? t('messages.skippedContent')
                      : t('messages.noContentHint')}
                  </p>
                </div>
              ) : (
                <ContentView
                  content={message.content}
                  channel={message.channel}
                  appName={config.title ?? 'App'}
                />
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}

/** The list's search and filters, kept in the address so Back from a copy returns to them. */
export interface MessagesSearch {
  q?: string;
  channel?: MessageLogChannel;
  status?: MessageLogStatus;
}

export const messagesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/messages',
  validateSearch: (search: Record<string, unknown>): MessagesSearch => {
    const known = <T extends string>(value: unknown, values: readonly T[]) =>
      (values as readonly unknown[]).includes(value) ? (value as T) : undefined;
    const channel = known(search.channel, ['email', 'push'] as const);
    const status = known(search.status, MESSAGE_LOG_STATUSES);
    return {
      ...(typeof search.q === 'string' && search.q !== '' ? { q: search.q } : {}),
      ...(channel === undefined ? {} : { channel }),
      ...(status === undefined ? {} : { status }),
    };
  },
  component: Messages,
});

export const messageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/messages/$id',
  component: MessagePage,
});

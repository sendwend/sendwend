import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, createRoute, useNavigate } from '@tanstack/react-router';
import { Lock, MailOpen, MousePointerClick } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '../../components/badge';
import { Button } from '../../components/button';
import { Card, CardHeader } from '../../components/card';
import { CHANNEL_ICON, TEMPLATE_ICON } from '../../components/channel-icon';
import { EmailFrame } from '../../components/email-frame';
import { SearchInput } from '../../components/input/search-input';
import { useNextPage } from '../../components/people-list';
import { useAgo } from '../../components/person-item';
import { Select } from '../../components/select';
import {
  MESSAGE_LOG_STATUSES,
  type MessageContentView,
  type MessageDetail,
  type MessageLogChannel,
  type MessageLogEntry,
  type MessageLogStatus,
  type MetricChannel,
} from '../../config';
import { LoadError, LoadFailure, Missing, MissingSource, NoMatches } from '../empty';
import { PageHeader } from '../page-header';
import { useDebounced } from '../use-debounced';
import { Route as rootRoute } from './__root';

const PAGE_SIZE = 50;
/** The selects' value for "every channel" / "every status". */
const ALL = 'all';

const STATUS_TONE: Record<MessageLogStatus, BadgeTone> = {
  delivered: 'green',
  sent: 'blue',
  undelivered: 'red',
  skipped: 'gray',
};

/** The glyph of where a copy landed; `push` (a skip with no device) as a push. */
function ChannelGlyph({ channel }: { channel: string }) {
  const Icon =
    (CHANNEL_ICON as Record<string, (typeof CHANNEL_ICON)[MetricChannel] | undefined>)[channel] ??
    (channel.startsWith('push') ? TEMPLATE_ICON.push : TEMPLATE_ICON.email);
  return <Icon className="size-4 shrink-0 text-secondary" aria-hidden />;
}

function StatusBadge({ status }: { status: MessageLogStatus }) {
  const { t } = useTranslation();
  return <Badge tone={STATUS_TONE[status]}>{t(`messages.status.${status}`)}</Badge>;
}

/** Opened and clicked, as two small marks; nothing when neither happened. */
function Engagement({ entry }: { entry: MessageLogEntry }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 text-secondary">
      {entry.openedAt !== null && (
        <span title={t('messages.opened')} className="inline-flex">
          <MailOpen className="size-3.5" aria-label={t('messages.opened')} />
        </span>
      )}
      {entry.clickedAt !== null && (
        <span title={t('messages.clicked')} className="inline-flex">
          <MousePointerClick className="size-3.5" aria-label={t('messages.clicked')} />
        </span>
      )}
    </span>
  );
}

/** What a row says the copy was about: its subject or title, else why there is none. */
function Title({ entry }: { entry: MessageLogEntry }) {
  const { t } = useTranslation();
  if (entry.title !== null) return <span className="truncate font-medium">{entry.title}</span>;
  return (
    <span className="inline-flex items-center gap-1 truncate text-secondary italic">
      {entry.status === 'skipped' ? (
        t('messages.notSent')
      ) : (
        <>
          <Lock className="size-3 shrink-0" aria-hidden />
          {t('messages.noContent')}
        </>
      )}
    </span>
  );
}

/**
 * Every copy the engine sent to a person, newest first: what it was about, who it went to, how it
 * ended. Search covers the recipient, the person, the template and the subject; a row opens the
 * copy with what it said.
 */
function Messages() {
  const { config } = messagesRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const ago = useAgo();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [channel, setChannel] = useState<MessageLogChannel | typeof ALL>(ALL);
  const [status, setStatus] = useState<MessageLogStatus | typeof ALL>(ALL);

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
  const narrowed = query.trim() !== '' || channel !== ALL || status !== ALL;
  const settled = data !== undefined && !logQuery.isPlaceholderData && search === query.trim();
  const none = settled && total === 0 && !logQuery.isError;
  const open = (id: string) => void navigate({ to: '/messages/$id', params: { id } });
  const clear = () => {
    setQuery('');
    setChannel(ALL);
    setStatus(ALL);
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
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full table-fixed text-sm">
                    <colgroup>
                      <col className="w-[34%]" />
                      <col className="w-[22%]" />
                      <col className="w-[18%]" />
                      <col className="w-[12%]" />
                      <col className="w-[14%]" />
                    </colgroup>
                    <thead className="text-left text-xs text-secondary">
                      <tr className="border-b">
                        <th className="px-5 py-2 font-medium">{t('messages.columns.message')}</th>
                        <th className="px-3 py-2 font-medium">{t('messages.columns.to')}</th>
                        <th className="px-3 py-2 font-medium">{t('messages.columns.workflow')}</th>
                        <th className="px-3 py-2 font-medium">{t('messages.columns.status')}</th>
                        <th className="px-5 py-2 text-right font-medium">
                          {t('messages.columns.sent')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {rows.map((entry) => (
                        <tr
                          key={entry.id}
                          className="cursor-pointer transition-colors hover:bg-hover"
                          onClick={() => open(entry.id)}
                        >
                          <td className="px-5 py-2.5">
                            <Link
                              to="/messages/$id"
                              params={{ id: entry.id }}
                              className="flex min-w-0 items-center gap-2 outline-none"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <ChannelGlyph channel={entry.channel} />
                              <span className="flex min-w-0 flex-col">
                                <Title entry={entry} />
                                <span className="truncate font-mono text-xs text-secondary">
                                  {entry.template}
                                </span>
                              </span>
                            </Link>
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate">{entry.personName ?? entry.person}</span>
                              <span
                                className="truncate text-xs text-secondary"
                                title={entry.recipient ?? undefined}
                              >
                                {entry.recipient ?? entry.person}
                              </span>
                            </span>
                          </td>
                          <td className="truncate px-3 py-2.5 text-secondary">
                            {entry.workflowName}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="flex items-center gap-2">
                              <StatusBadge status={entry.status} />
                              <Engagement entry={entry} />
                            </span>
                          </td>
                          <td
                            className="px-5 py-2.5 text-right text-xs whitespace-nowrap text-secondary tabular-nums"
                            title={new Date(entry.at).toLocaleString(i18n.language)}
                          >
                            {ago(entry.at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ul className="divide-y md:hidden">
                  {rows.map((entry) => (
                    <li key={entry.id}>
                      <Link
                        to="/messages/$id"
                        params={{ id: entry.id }}
                        className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-hover"
                      >
                        <ChannelGlyph channel={entry.channel} />
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <Title entry={entry} />
                          <span className="truncate text-xs text-secondary">
                            {entry.recipient ?? entry.personName ?? entry.person}
                          </span>
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <StatusBadge status={entry.status} />
                          <span className="text-xs text-secondary">{ago(entry.at)}</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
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

/** What the copy said: the email in a frame, a push as its notification. */
function ContentView({ content }: { content: MessageContentView }) {
  const { t } = useTranslation();
  if (content.channel === 'email') {
    return (
      <>
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-b px-4 py-3 text-sm sm:px-5">
          <dt className="text-secondary">{t('messages.fields.from')}</dt>
          <dd className="truncate">{content.from}</dd>
          {content.replyTo !== undefined && (
            <>
              <dt className="text-secondary">{t('messages.fields.replyTo')}</dt>
              <dd className="truncate">{content.replyTo}</dd>
            </>
          )}
          <dt className="text-secondary">{t('messages.fields.subject')}</dt>
          <dd className="font-medium break-words">{content.subject}</dd>
        </dl>
        <div className="bg-white">
          <EmailFrame title={content.subject} html={content.html} className="w-full" />
        </div>
      </>
    );
  }
  return (
    <div className="px-4 py-4 sm:px-5">
      <div className="max-w-sm rounded-2xl bg-gray-100 px-4 py-3 shadow-sm dark:bg-gray-800">
        <p className="text-sm font-semibold break-words">{content.title}</p>
        <p className="mt-0.5 text-sm break-words text-secondary">{content.body}</p>
      </div>
      {(content.url !== undefined || content.image !== undefined) && (
        <dl className="mt-3 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          {content.url !== undefined && (
            <>
              <dt className="text-secondary">{t('messages.fields.url')}</dt>
              <dd className="truncate font-mono text-xs">{content.url}</dd>
            </>
          )}
          {content.image !== undefined && (
            <>
              <dt className="text-secondary">{t('messages.fields.image')}</dt>
              <dd className="truncate font-mono text-xs">{content.image}</dd>
            </>
          )}
        </dl>
      )}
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
  const parent = { label: t('messages.title'), to: '/messages' as const };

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
          [t('messages.fields.status'), <StatusBadge key="s" status={message.status} />],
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
            <Link
              key="w"
              to="/workflows/$id"
              params={{ id: message.workflow }}
              className="text-accent-text hover:underline"
            >
              {message.workflowName}
            </Link>,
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
          <div className="grid items-start gap-6 lg:grid-cols-3">
            <Card className="lg:col-span-1">
              <CardHeader title={t('messages.delivery')} />
              <dl
                className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 px-4 py-3 text-sm sm:px-5"
                data-testid="message-facts"
              >
                {facts
                  .filter(([, value]) => value !== null && value !== undefined && value !== '')
                  .map(([label, value]) => (
                    <div key={label} className="col-span-2 grid grid-cols-subgrid">
                      <dt className="whitespace-nowrap text-secondary">{label}</dt>
                      <dd className="min-w-0 truncate">{value}</dd>
                    </div>
                  ))}
              </dl>
            </Card>
            <Card className="overflow-hidden lg:col-span-2">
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
                <ContentView content={message.content} />
              )}
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}

export const messagesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/messages',
  component: Messages,
});

export const messageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/messages/$id',
  component: MessagePage,
});

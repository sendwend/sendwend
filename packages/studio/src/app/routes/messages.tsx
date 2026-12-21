import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, createRoute, useNavigate } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '../../components/badge';
import { Button } from '../../components/button';
import { Card, CardHeader } from '../../components/card';
import { CHANNEL_ICON, TEMPLATE_ICON } from '../../components/channel-icon';
import { EmailFrame } from '../../components/email-frame';
import { SearchInput } from '../../components/input/search-input';
import { useNextPage } from '../../components/people-list';
import { useAgo } from '../../components/person-item';
import {
  type PreviewDevice,
  type PreviewScheme,
  PreviewStage,
} from '../../components/preview-stage';
import { type PushPlatform, PushPreview } from '../../components/push-preview';
import { Select } from '../../components/select';
import {
  MESSAGE_LOG_STATUSES,
  type MessageContentView,
  type MessageDetail,
  type MessageLogChannel,
  type MessageLogEntry,
  type MessageLogStatus,
  type MetricChannel,
  searchWords,
} from '../../config';
import { emailDocument } from '../../utils/email-document';
import { LoadError, LoadFailure, Missing, MissingSource, NoMatches } from '../empty';
import { useTheme } from '../integrations/theme/root-provider';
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

/** The lock screen a push copy went to; a web push has none of its own, so it shows both. */
const PLATFORM_OF: Record<string, PushPlatform | undefined> = {
  push_ios: 'ios',
  push_android: 'android',
};

/* One accent for everything that reached the person; gray where it did not, red where it failed. */
const STATUS_TONE: Record<MessageLogStatus, BadgeTone> = {
  clicked: 'accentSoft',
  human_opened: 'accentSoft',
  machine_opened: 'accentSoft',
  delivered: 'accentSoft',
  sent: 'gray',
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

/** Where a copy got to, with when each step happened on hover. */
function StatusBadge({ entry }: { entry: MessageLogEntry }) {
  const { t, i18n } = useTranslation();
  const when = (at: string | null) =>
    at === null ? null : new Date(at).toLocaleString(i18n.language);
  const steps = [
    [t('messages.fields.sent'), when(entry.at)],
    [t('messages.fields.opened'), when(entry.openedAt)],
    [t('messages.fields.clicked'), when(entry.clickedAt)],
  ].filter((step): step is [string, string] => step[1] !== null);
  return (
    <span title={steps.map(([label, at]) => `${label}: ${at}`).join('\n')}>
      <Badge tone={STATUS_TONE[entry.status]}>{t(`messages.status.${entry.status}`)}</Badge>
    </span>
  );
}

/** Text with the searched words marked where they appear, case ignored. */
function Highlight({ text, words }: { text: string; words: readonly string[] }) {
  if (words.length === 0) return text;
  const pattern = new RegExp(
    `(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)).join('|')})`,
    'gi'
  );
  return text.split(pattern).map((part, index) =>
    index % 2 === 1 ? (
      <mark key={index} className="rounded-sm bg-accent-soft text-inherit">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

/**
 * What a row says the copy was about: its subject or title; without one, the template it came
 * from, behind a lock that says the content is not kept (or that nothing was sent).
 */
function Title({ entry, words = [] }: { entry: MessageLogEntry; words?: readonly string[] }) {
  const { t } = useTranslation();
  if (entry.title !== null)
    return (
      <span className="truncate font-medium">
        <Highlight text={entry.title} words={words} />
      </span>
    );
  const why = entry.status === 'skipped' ? t('messages.notSent') : t('messages.noContent');
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-secondary" title={why}>
      <Lock className="size-4 shrink-0" aria-label={why} />
      <span className="truncate">
        <Highlight text={entry.template} words={words} />
      </span>
    </span>
  );
}

/** Who it went to, on one line: the person's name, then the address or device it reached. */
function Recipient({ entry, words = [] }: { entry: MessageLogEntry; words?: readonly string[] }) {
  const name = entry.personName ?? entry.person;
  const address = entry.recipient;
  return (
    <span
      className="flex min-w-0 items-baseline gap-1.5"
      title={[name, address].filter(Boolean).join(' · ')}
    >
      <span className="max-w-full shrink-0 truncate">
        <Highlight text={name} words={words} />
      </span>
      {address !== null && address !== name && (
        <span className="truncate text-xs text-secondary">
          <Highlight text={address} words={words} />
        </span>
      )}
    </span>
  );
}

interface Day {
  key: string;
  label: string;
  entries: MessageLogEntry[];
}

/** Rows grouped by the local day they were sent, newest first, each under its day's name. */
function groupByDay(
  rows: readonly MessageLogEntry[],
  names: { today: string; yesterday: string },
  language: string
): Day[] {
  const dayOf = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  const now = new Date();
  const today = dayOf(now);
  const yesterday = dayOf(new Date(now.getTime() - 86_400_000));
  const days: Day[] = [];
  for (const entry of rows) {
    const at = new Date(entry.at);
    const key = dayOf(at);
    let day = days.at(-1);
    if (day?.key !== key) {
      const label =
        key === today
          ? names.today
          : key === yesterday
            ? names.yesterday
            : at.toLocaleDateString(language, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
              });
      day = { key, label, entries: [] };
      days.push(day);
    }
    day.entries.push(entry);
  }
  return days;
}

/**
 * Every copy the engine sent to a person, newest first: what it was about, who it went to, how it
 * ended. Search matches every word against the person, the address, the subject or push text, the
 * template, the workflow and the ids; a row opens the
 * copy with what it said.
 */
function Messages() {
  const { config } = messagesRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const ago = useAgo();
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
  const clock = (at: string) =>
    new Date(at).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' });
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
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full table-fixed text-sm">
                    <thead className="text-left text-xs text-secondary">
                      <tr className="border-b">
                        <th className="w-28 py-2 pr-3 pl-5 font-medium">
                          {t('messages.columns.sent')}
                        </th>
                        <th className="px-3 py-2 font-medium">{t('messages.columns.message')}</th>
                        <th className="w-[26%] px-3 py-2 font-medium">
                          {t('messages.columns.to')}
                        </th>
                        <th className="hidden w-48 px-3 py-2 font-medium 2xl:table-cell">
                          {t('messages.columns.workflow')}
                        </th>
                        <th className="w-36 py-2 pr-5 pl-3 text-right font-medium">
                          {t('messages.columns.status')}
                        </th>
                      </tr>
                    </thead>
                    {days.map((day) => (
                      <tbody key={day.key}>
                        <tr className="border-b bg-page">
                          <th
                            colSpan={4}
                            scope="rowgroup"
                            className="px-5 py-1.5 text-left text-xs font-medium text-secondary"
                          >
                            {day.label}
                          </th>
                          {/* The workflow column, where it shows: a span past it would add a column. */}
                          <td aria-hidden className="hidden 2xl:table-cell" />
                        </tr>
                        {day.entries.map((entry) => (
                          <tr
                            key={entry.id}
                            className="cursor-pointer border-b transition-colors last:border-b-0 hover:bg-hover"
                            onClick={() => open(entry.id)}
                          >
                            <td
                              className="py-3 pr-3 pl-5 whitespace-nowrap text-secondary tabular-nums"
                              title={`${new Date(entry.at).toLocaleString(i18n.language)} · ${ago(entry.at)}`}
                            >
                              {clock(entry.at)}
                            </td>
                            <td className="px-3 py-3">
                              <Link
                                to="/messages/$id"
                                params={{ id: entry.id }}
                                className="flex min-w-0 items-center gap-2.5 outline-none"
                                title={`${entry.workflowName} · ${entry.template}`}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <ChannelGlyph channel={entry.channel} />
                                <Title entry={entry} words={words} />
                              </Link>
                            </td>
                            <td className="px-3 py-3">
                              <Recipient entry={entry} words={words} />
                            </td>
                            <td className="hidden truncate px-3 py-3 text-secondary 2xl:table-cell">
                              <Highlight text={entry.workflowName} words={words} />
                            </td>
                            <td className="py-3 pr-5 pl-3 text-right">
                              <StatusBadge entry={entry} />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    ))}
                  </table>
                </div>
                <div className="md:hidden">
                  {days.map((day) => (
                    <section key={day.key}>
                      <h3 className="border-b bg-page px-4 py-1.5 text-xs font-medium text-secondary">
                        {day.label}
                      </h3>
                      <ul className="divide-y border-b last:border-b-0">
                        {day.entries.map((entry) => (
                          <li key={entry.id}>
                            <Link
                              to="/messages/$id"
                              params={{ id: entry.id }}
                              className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-hover"
                            >
                              <span className="mt-0.5">
                                <ChannelGlyph channel={entry.channel} />
                              </span>
                              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <Title entry={entry} words={words} />
                                <span className="truncate text-xs text-secondary">
                                  {entry.recipient ?? entry.personName ?? entry.person}
                                </span>
                              </span>
                              <span className="flex shrink-0 flex-col items-end gap-1">
                                <StatusBadge entry={entry} />
                                <span className="text-xs text-secondary tabular-nums">
                                  {clock(entry.at)}
                                </span>
                              </span>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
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

/**
 * What the copy said, on the same stage the template page previews with: the email in its frame,
 * a push on both platforms' lock screens, with the stage's light/dark, device and zoom controls.
 */
function ContentView({
  content,
  channel,
  appName,
}: {
  content: MessageContentView;
  /** Where the copy landed (`push_ios`, `push_android`…): a push shows that platform's lock screen. */
  channel: string;
  appName: string;
}) {
  const { t } = useTranslation();
  const { resolved: studioScheme } = useTheme();
  /* The stage follows the studio theme until the toggle is clicked, like the template page. */
  const [schemeOverride, setSchemeOverride] = useState<PreviewScheme | undefined>(undefined);
  const scheme = schemeOverride ?? studioScheme;
  const [device, setDevice] = useState<PreviewDevice>('desktop');
  const [zoom, setZoom] = useState(1);
  return (
    <>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-b px-4 py-3 text-sm sm:px-5">
        {content.channel === 'email' ? (
          <>
            <dt className="text-secondary">{t('messages.fields.from')}</dt>
            <dd className="[overflow-wrap:anywhere]">{content.from}</dd>
            {content.replyTo !== undefined && (
              <>
                <dt className="text-secondary">{t('messages.fields.replyTo')}</dt>
                <dd className="[overflow-wrap:anywhere]">{content.replyTo}</dd>
              </>
            )}
            <dt className="text-secondary">{t('messages.fields.subject')}</dt>
            <dd className="font-medium break-words">{content.subject}</dd>
          </>
        ) : (
          <>
            <dt className="text-secondary">{t('messages.fields.title')}</dt>
            <dd className="font-medium break-words">{content.title}</dd>
            {content.url !== undefined && (
              <>
                <dt className="text-secondary">{t('messages.fields.url')}</dt>
                <dd className="font-mono text-xs [overflow-wrap:anywhere]">{content.url}</dd>
              </>
            )}
            {content.image !== undefined && (
              <>
                <dt className="text-secondary">{t('messages.fields.image')}</dt>
                <dd className="font-mono text-xs [overflow-wrap:anywhere]">{content.image}</dd>
              </>
            )}
          </>
        )}
      </dl>
      <PreviewStage
        scheme={scheme}
        onSchemeChange={setSchemeOverride}
        zoom={zoom}
        onZoomChange={setZoom}
        {...(content.channel === 'email' ? { device, onDeviceChange: setDevice } : {})}
      >
        {content.channel === 'email' ? (
          <EmailFrame
            title={content.subject}
            html={emailDocument(content.html, scheme)}
            /* Square corners: this box is the email's viewport, as on the template page. */
            className="mx-auto border"
            style={{
              borderColor: scheme === 'dark' ? 'var(--color-gray-700)' : 'var(--color-gray-300)',
              backgroundColor: '#fff',
              width: device === 'mobile' ? 375 : '100%',
              maxWidth: device === 'mobile' ? 375 : 672,
              transform: `scale(${zoom})`,
              transformOrigin: 'top center',
            }}
          />
        ) : (
          <PushPreview
            appName={appName}
            title={content.title}
            body={content.body}
            scheme={scheme}
            zoom={zoom}
            {...(PLATFORM_OF[channel] === undefined ? {} : { platforms: [PLATFORM_OF[channel]] })}
          />
        )}
      </PreviewStage>
    </>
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

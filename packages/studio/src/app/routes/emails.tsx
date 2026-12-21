import { createRoute, useNavigate } from '@tanstack/react-router';
import {
  BellRing,
  Inbox,
  LayoutGrid,
  LayoutTemplate,
  List,
  type LucideIcon,
  Mails,
  Receipt,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TEMPLATE_ICON } from '../../components/channel-icon';
import { EmailList } from '../../components/email-list';
import { EmptyState } from '../../components/empty-state';
import { IconSwitch } from '../../components/icon-switch';
import { NoTemplates } from '../../components/illustration/spots';
import { SearchInput } from '../../components/input/search-input';
import { Select } from '../../components/select';
import { collectTemplates } from '../../components/template-refs';
import { TemplatesPage } from '../../components/templates-page';
import { TestSendButton } from '../../components/test-send';
import { displayName } from '../../utils/label';
import {
  type Props,
  lookupTemplate,
  resolveDiscord,
  resolvePush,
  resolveSlack,
} from '../../utils/template-content';
import { useEmailPreview } from '../email-preview';
import { DocsLink, Missing, NoMatches } from '../empty';
import { useTheme } from '../integrations/theme/root-provider';
import { PageHeader } from '../page-header';
import { TEMPLATE_TYPES, TemplateCards, templateItems } from '../template-cards';
import { useSearch } from '../use-search';
import { Route as rootRoute } from './__root';

/* ---------------------------------- List ---------------------------------- */

/** The type filter's value for "every type"; channels never start with a colon. */
const ALL_TYPES = ':all';
/**
 * The email kind filter, shown once the type is email: every email, the transactional ones,
 * the ones under any subscription topic, or one topic (its id after `topic:`).
 */
const ALL_KINDS = ':all';
const TRANSACTIONAL = ':transactional';
const SUBSCRIPTION = ':subscription';
const TOPIC_PREFIX = 'topic:';

function kindMatches(kind: string, topic: string | null | undefined): boolean {
  if (kind === ALL_KINDS) return true;
  /* An email with no content registered has no topic to go by: only "all" lists it. */
  if (topic === undefined) return false;
  if (kind === TRANSACTIONAL) return topic === null;
  if (kind === SUBSCRIPTION) return topic !== null;
  return topic === kind.slice(TOPIC_PREFIX.length);
}
/** The list by default: more templates at a glance. The grid shows what each one sends. */
const VIEWS = ['list', 'grid'] as const;
type View = (typeof VIEWS)[number];
const VIEW_ICON: Record<View, LucideIcon> = { list: List, grid: LayoutGrid };
const VIEW_KEY = 'sendwend-studio-templates-view';

function storedView(): View {
  return VIEWS.find((view) => view === localStorage.getItem(VIEW_KEY)) ?? 'list';
}

function EmailsIndex() {
  const { config } = emailsIndexRoute.useRouteContext();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [type, setType] = useState(ALL_TYPES);
  const [kind, setKind] = useState(ALL_KINDS);
  const { resolved } = useTheme();
  const [view, setView] = useState(storedView);

  const items = useMemo(() => templateItems(config), [config]);

  /* The channels this project's templates use, in a fixed order, for the type filter. */
  const typeOptions = useMemo(() => {
    const present = new Set(items.map((item) => item.type));
    return [
      { value: ALL_TYPES, label: t('emails.types.all'), icon: LayoutTemplate },
      ...TEMPLATE_TYPES.filter((channel) => present.has(channel)).map((channel) => ({
        value: channel,
        label: t(`emails.types.${channel}`),
        icon: TEMPLATE_ICON[channel],
      })),
    ];
  }, [items, t]);

  /*
   * The kinds of email this project has: transactional, any topic, then each topic in name
   * order. Each topic gets its own entry only when there are two or more of them; with one,
   * "Subscription" already is it.
   */
  const kindOptions = useMemo(() => {
    const topics = new Set<string>();
    let transactional = false;
    for (const item of items) {
      if (item.type !== 'email' || item.topic === undefined) continue;
      if (item.topic === null) transactional = true;
      else topics.add(item.topic);
    }
    return [
      { value: ALL_KINDS, label: t('emails.kinds.all'), icon: Mails },
      ...(transactional
        ? [{ value: TRANSACTIONAL, label: t('emails.kinds.transactional'), icon: Receipt }]
        : []),
      ...(topics.size > 0
        ? [{ value: SUBSCRIPTION, label: t('emails.kinds.subscription'), icon: Inbox }]
        : []),
      ...(topics.size > 1
        ? [...topics].sort().map((topic) => ({
            value: `${TOPIC_PREFIX}${topic}`,
            label: t('emails.kinds.topic', { topic }),
            icon: BellRing,
          }))
        : []),
    ];
  }, [items, t]);
  const emailKind = type === 'email' ? kind : ALL_KINDS;

  /* The type, then the search over everything a template is known by: key, name, description. */
  const matches = useSearch(config.stats, 'templates', query);
  const filtered = items.filter(
    (item) =>
      (type === ALL_TYPES || item.type === type) &&
      kindMatches(emailKind, item.topic) &&
      matches(item.key, item.name, item.description)
  );

  const open = (key: string, channel: string) =>
    void navigate({ to: '/templates/$key', params: { key }, search: { channel } });

  if (items.length === 0) {
    return (
      <>
        <PageHeader title={t('emails.title')} />
        <div className="flex flex-1 flex-col px-6 pb-6">
          <EmptyState
            fill
            art={<NoTemplates />}
            title={t('emails.none')}
            actions={<DocsLink page="templates">{t('empty.docs.templates')}</DocsLink>}
          >
            {t('emails.noneText')}
          </EmptyState>
        </div>
      </>
    );
  }

  return (
    /* Nothing here scrolls: the shell's content column is the one scrollport. */
    <div className="flex-1">
      <PageHeader
        title={t('emails.title')}
        description={t('emails.listDescription', { count: items.length })}
      >
        <SearchInput
          size="md"
          className="sm:flex-1"
          placeholder={t('emails.searchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select
          className="sm:w-56"
          aria-label={t('emails.typeFilter')}
          options={typeOptions}
          value={type}
          onChange={(next) => {
            setType(next);
            setKind(ALL_KINDS);
          }}
        />
        {/*
         * Only email says whether it is transactional; the filter goes with the type, and
         * only when the emails are of more than one kind (all, plus at least two others).
         */}
        {type === 'email' && kindOptions.length > 2 && (
          <Select
            className="sm:w-56"
            aria-label={t('emails.kinds.label')}
            options={kindOptions}
            value={kind}
            onChange={setKind}
          />
        )}
        <IconSwitch
          size="md"
          className="max-sm:self-end"
          label={t('emails.views.label')}
          value={view}
          onChange={(next) => {
            setView(next);
            localStorage.setItem(VIEW_KEY, next);
          }}
          options={VIEWS.map((value) => ({
            value,
            label: t(`emails.views.${value}`),
            icon: VIEW_ICON[value],
          }))}
        />
      </PageHeader>
      <div className="px-6 pb-6">
        {filtered.length === 0 ? (
          <NoMatches
            title={
              query.trim() === ''
                ? t('emails.noneOfType')
                : t('emails.noMatches', { query: query.trim() })
            }
            searched={query.trim() !== ''}
            filters
            onClear={() => {
              setQuery('');
              setType(ALL_TYPES);
              setKind(ALL_KINDS);
            }}
          />
        ) : view === 'grid' ? (
          <TemplateCards
            items={filtered}
            config={config}
            scheme={resolved}
            onOpen={(item) => open(item.key, item.channel)}
          />
        ) : (
          <EmailList items={filtered} onOpen={open} />
        )}
      </div>
    </div>
  );
}

export const emailsIndexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/templates',
  component: EmailsIndex,
});

function EmailView() {
  const { key } = emailRoute.useParams();
  const { channel } = emailRoute.useSearch();
  const { config } = emailRoute.useRouteContext();
  const { t } = useTranslation();
  const { resolved: studioScheme } = useTheme();

  const refs = useMemo(() => collectTemplates(Object.values(config.workflows), config), [config]);
  /*
   * The key plus the channel the link carried: one key may be registered as
   * an email and as a push, and those are two templates. Without a channel the
   * first reference wins, as before.
   */
  const ref =
    refs.find(
      (candidate) => candidate.key === key && (channel ?? candidate.channel) === candidate.channel
    ) ?? refs.find((candidate) => candidate.key === key);
  const activeChannel = ref?.channel ?? channel ?? 'email';

  /*
   * In-memory props for the preview, tied to the template they were typed
   * for: switching template drops them, an HMR edit keeps them and validates
   * them again against the new schema.
   */
  const [override, setOverride] = useState<{ id: string; props: Props } | undefined>();
  const id = `${activeChannel}:${key}`;
  const previewProps = override?.id === id ? override.props : undefined;
  /* The editor's text that is not JSON, for this template: a test send waits for valid props. */
  const [invalidFor, setInvalidFor] = useState<string | undefined>();
  /* Leaving a template drops it, as the editor does its text: coming back shows valid props. */
  if (invalidFor !== undefined && invalidFor !== id) setInvalidFor(undefined);

  /* Only email renders a document; every other channel's content is data. */
  const found = lookupTemplate(config, activeChannel, key);
  const selected = found?.channel === 'email' ? found.entry : undefined;
  /* The other channels' content is data, produced here as the preview below produces it. */
  const content =
    found?.channel === 'push'
      ? resolvePush(found.entry, previewProps)
      : found?.channel === 'slack'
        ? resolveSlack(found.entry, previewProps)
        : found?.channel === 'discord'
          ? resolveDiscord(found.entry, previewProps)
          : undefined;
  const { data, error, isPending } = useEmailPreview(selected, key, config.email, previewProps);

  /* Neither registered nor sent by any workflow; one only referenced still has its own page. */
  if (ref === undefined && found === undefined) {
    return (
      <div className="flex-1">
        <PageHeader parent={{ label: t('nav.templates'), to: '/templates' }} title={key} />
        <Missing title={t('emails.notFound', { key })} to="/templates" back={t('emails.backTo')}>
          {t('emails.notFoundHint')}
        </Missing>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        parent={{ label: t('nav.templates'), to: '/templates' }}
        /* The display name of exactly this template: its channel's registry, not the first key match. */
        title={displayName(found?.entry.title, key)}
      >
        {/* Undefined, not false: the header hides its row on a phone only without children. */}
        {found === undefined ? undefined : (
          <TestSendButton
            /* Its state is this template's, not the last one's. */
            key={id}
            channel={found.channel}
            templateKey={key}
            props={previewProps}
            blocked={
              invalidFor === id ||
              (found.channel === 'email' ? data?.status === 'invalid' : !content?.ok)
            }
            push={content?.ok === true && 'push' in content ? content.push : undefined}
          />
        )}
      </PageHeader>
      <div className="flex flex-1 flex-col">
        <TemplatesPage
          refs={refs}
          emails={config.emails}
          pushes={config.pushes}
          discords={config.discords}
          slacks={config.slacks}
          {...(config.title !== undefined ? { appName: config.title } : {})}
          defaultScheme={studioScheme}
          selected={key}
          selectedChannel={activeChannel}
          emailConfig={config.email}
          previewProps={previewProps}
          onPreviewPropsChange={(props) =>
            setOverride(props === undefined ? undefined : { id, props })
          }
          onPreviewPropsInvalid={(message) => setInvalidFor(message === undefined ? undefined : id)}
          preview={{
            ...(data?.status === 'ok' ? { html: data.html } : {}),
            ...(data?.subject !== undefined ? { subject: data.subject } : {}),
            ...(data?.status === 'invalid' ? { failure: data.failure } : {}),
            ...(error ? { error: error.message } : {}),
            loading: isPending && selected !== undefined,
          }}
        />
      </div>
    </div>
  );
}

export const emailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/templates/$key',
  /* `?channel=push` picks the push when one key is registered in several registries. */
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === 'string' ? { channel: search.channel } : {},
  component: EmailView,
});

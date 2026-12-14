import { createRoute, useNavigate } from '@tanstack/react-router';
import {
  Bell,
  LayoutTemplate,
  type LucideIcon,
  Mail,
  MessageCircle,
  MessagesSquare,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Breadcrumb } from '../../components/breadcrumb';
import { EmailList, type EmailListItem } from '../../components/email-list';
import { SearchInput } from '../../components/input/search-input';
import { Select } from '../../components/select';
import { collectTemplates } from '../../components/template-refs';
import { TemplatesPage } from '../../components/templates-page';
import { displayName } from '../../utils/label';
import { type Props, lookupTemplate } from '../../utils/template-content';
import { useEmailPreview } from '../email-preview';
import { useTheme } from '../integrations/theme/root-provider';
import { PageChrome } from '../page-chrome';
import { Route as rootRoute } from './__root';

/* ---------------------------------- List ---------------------------------- */

/** The type filter's value for "every type"; channels never start with a colon. */
const ALL_TYPES = ':all';
/** Template types in the filter's order; a reference without a channel is an email. */
const TYPES = ['email', 'push', 'slack', 'discord'] as const;
/** The same glyph per type as the list's rows. */
const TYPE_ICON: Record<(typeof TYPES)[number], LucideIcon> = {
  email: Mail,
  push: Bell,
  slack: MessagesSquare,
  discord: MessageCircle,
};

function EmailsIndex() {
  const { config } = emailsIndexRoute.useRouteContext();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [type, setType] = useState(ALL_TYPES);

  const items = useMemo(() => {
    const refs = collectTemplates(Object.values(config.workflows), config);
    return refs.map((ref) => {
      // Each channel reads its own registry — a push key is registered in `pushes`,
      // a chat key in the registry named after its client
      const found = lookupTemplate(config, ref.channel, ref.key);
      const labels = { name: found?.entry.title, description: found?.entry.description };
      const item: EmailListItem = {
        key: ref.key,
        channel: ref.channel,
        registered: found !== undefined,
      };
      if (labels.name !== undefined) item.name = labels.name;
      if (labels.description !== undefined) item.description = labels.description;
      return item;
    });
  }, [config]);

  /* The channels this project's templates use, in a fixed order, for the type filter. */
  const typeOptions = useMemo(() => {
    const present = new Set(items.map((item) => item.channel ?? 'email'));
    return [
      { value: ALL_TYPES, label: t('emails.types.all'), icon: LayoutTemplate },
      ...TYPES.filter((channel) => present.has(channel)).map((channel) => ({
        value: channel,
        label: t(`emails.types.${channel}`),
        icon: TYPE_ICON[channel],
      })),
    ];
  }, [items, t]);

  /* The type, then a substring match over everything a template is known by: key, name, description. */
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter(
      (item) =>
        (type === ALL_TYPES || (item.channel ?? 'email') === type) &&
        (needle === '' ||
          [item.key, item.name ?? '', item.description ?? ''].some((text) =>
            text.toLowerCase().includes(needle)
          ))
    );
  }, [items, query, type]);

  if (items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted">
        {t('emails.empty')}
      </div>
    );
  }

  return (
    /* Nothing here scrolls: the shell's content column is the one scrollport. */
    <div className="flex-1">
      <PageChrome breadcrumb={<Breadcrumb items={[{ label: t('nav.templates') }]} />} />
      <div className="p-6">
        {/* Title, then search and the type filter above the list, as on People. */}
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight">{t('emails.title')}</h1>
          <p className="mt-1 max-w-2xl text-sm text-secondary">
            {t('emails.listDescription', { count: items.length })}
          </p>
        </div>
        <div className="mb-3 flex flex-col gap-2 sm:flex-row">
          <SearchInput
            size="md"
            className="flex-1"
            placeholder={t('emails.searchPlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Select className="sm:w-56" options={typeOptions} value={type} onChange={setType} />
        </div>
        {filtered.length === 0 ? (
          <div className="flex items-center justify-center py-24 text-sm text-muted">
            {query.trim() === ''
              ? t('emails.noneOfType')
              : t('emails.noMatches', { query: query.trim() })}
          </div>
        ) : (
          <EmailList
            items={filtered}
            onOpen={(key, channel) =>
              void navigate({ to: '/templates/$key', params: { key }, search: { channel } })
            }
          />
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

  /* Only email renders a document; every other channel's content is data. */
  const found = lookupTemplate(config, activeChannel, key);
  const selected = found?.channel === 'email' ? found.entry : undefined;
  const { data, error, isPending } = useEmailPreview(selected, key, config.email, previewProps);

  return (
    <div className="flex flex-1 flex-col">
      {/* The header is the root's: breadcrumb with the template switcher as its leaf. */}
      <PageChrome
        breadcrumb={
          <Breadcrumb
            items={[
              { label: t('nav.templates'), to: '/templates' },
              {
                /* The display name of exactly this template: its channel's registry, not the first key match. */
                label: displayName(found?.entry.title, key),
                to: '/templates/$key',
                params: { key },
                search: { channel: activeChannel },
              },
              /*
                The leaf is the page name, still "Preview" now that the
                single-item tab strip is gone: the workflow detail page keeps
                real tabs and ends its breadcrumb on one, so dropping it here
                would leave the three detail pages shaped differently.
              */
              { label: t('emails.tabs.preview') },
            ]}
          />
        }
      />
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
          preview={{
            ...(data?.status === 'ok' ? { html: data.html } : {}),
            ...(data?.status === 'ok' && data.subject !== undefined
              ? { subject: data.subject }
              : {}),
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

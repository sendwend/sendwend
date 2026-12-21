import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EmailTemplate } from 'sendwend';
import { Badge } from '../components/badge';
import { TEMPLATE_ICON } from '../components/channel-icon';
import { superellipse } from '../components/corner-shape';
import { DiscordPreview } from '../components/discord-preview';
import { PushFace } from '../components/push-thumbnail';
import { SlackPreview } from '../components/slack-preview';
import { collectTemplates } from '../components/template-refs';
import { ThumbnailStatus } from '../components/thumbnail-window';
import type { ResolvedStudioConfig } from '../config';
import { cn } from '../utils/cn';
import { emailDocument } from '../utils/email-document';
import { displayName } from '../utils/label';
import {
  type TemplateChannel,
  type TemplateEntry,
  formatIssues,
  lookupTemplate,
  prepareEmail,
  resolveDiscord,
  resolvePush,
  resolveSlack,
} from '../utils/template-content';
import { useEmailPreview } from './email-preview';

/** Template types in the order the page lists and filters them. */
export const TEMPLATE_TYPES = [
  'email',
  'push',
  'slack',
  'discord',
] as const satisfies readonly TemplateChannel[];

const typeOf = (channel: string): TemplateChannel =>
  TEMPLATE_TYPES.find((type) => type === channel) ?? 'email';

export interface TemplateItem {
  /** Wire key: how workflows reference the template. Identity, not a label. */
  key: string;
  /** Which registry: one key can name an email and a push. */
  channel: string;
  type: TemplateChannel;
  /** False when a workflow references the key but nothing is registered for it. */
  registered: boolean;
  /** What the project registered. */
  found?: TemplateEntry;
  name?: string;
  description?: string;
  /**
   * A registered email's subscription topic, null when it is transactional. Undefined for
   * every other channel and for an email with no content registered.
   */
  topic?: string | null;
}

/** Every template the workflows reference, type by type and by key within one. */
export function templateItems(config: ResolvedStudioConfig): TemplateItem[] {
  const items = collectTemplates(Object.values(config.workflows), config).map((ref) => {
    // Each channel reads its own registry: a push key is registered in `pushes`
    const found = lookupTemplate(config, ref.channel, ref.key);
    const item: TemplateItem = {
      key: ref.key,
      channel: ref.channel,
      type: typeOf(ref.channel),
      registered: found !== undefined,
    };
    if (found === undefined) return item;
    item.found = found;
    item.name = found.entry.title;
    if (found.entry.description !== undefined) item.description = found.entry.description;
    if (found.channel === 'email') item.topic = found.entry.topic;
    return item;
  });
  return TEMPLATE_TYPES.flatMap((type) => items.filter((item) => item.type === type));
}

/** Emails are laid out at this width and scaled to the card, never reflowed. */
const EMAIL_WIDTH = 600;
/** Every window is as tall as the next, so the rows line up whatever the message's length. */
const WINDOW_HEIGHT = 224;

/** The window's width, and whether it has come near the viewport (and so is worth rendering). */
function useWindow() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const resize = new ResizeObserver(() => setWidth(element.clientWidth));
    resize.observe(element);
    if (typeof IntersectionObserver === 'undefined') return () => resize.disconnect();
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setNear(true);
        seen.disconnect();
      },
      /* `scrollMargin` for the shell's scrolling column, which clips the cards before the viewport. */
      { rootMargin: '400px', scrollMargin: '400px' }
    );
    seen.observe(element);
    return () => {
      resize.disconnect();
      seen.disconnect();
    };
  }, []);
  return { ref, width, near };
}

function EmailFace({
  template,
  config,
  scheme,
  width,
}: {
  template: Extract<TemplateEntry, { channel: 'email' }>['entry'];
  config: ResolvedStudioConfig;
  scheme: 'light' | 'dark';
  width: number;
}) {
  const { t } = useTranslation();
  const { data, error } = useEmailPreview(template, template.id, config.email);
  const failure = data?.status === 'invalid' ? formatIssues(data.failure) : error?.message;
  if (failure !== undefined) return <ThumbnailStatus tone="error">{failure}</ThumbnailStatus>;
  if (data?.status !== 'ok' || width === 0) {
    return <ThumbnailStatus>{t('emails.rendering')}</ThumbnailStatus>;
  }
  const scale = width / EMAIL_WIDTH;
  return (
    <iframe
      title={template.title}
      srcDoc={`${emailDocument(data.html, scheme)}<style>html,body{overflow:hidden}</style>`}
      /* A picture of a document: no allow-scripts, so nothing in it runs. */
      sandbox=""
      tabIndex={-1}
      className="block origin-top-left border-0 bg-white"
      style={{
        width: EMAIL_WIDTH,
        height: Math.ceil(WINDOW_HEIGHT / scale),
        transform: `scale(${scale})`,
      }}
    />
  );
}

/** The message itself, from its own `preview` props and the same checked content a send uses. */
function Face({
  found,
  config,
  scheme,
  width,
}: {
  found: TemplateEntry;
  config: ResolvedStudioConfig;
  scheme: 'light' | 'dark';
  width: number;
}) {
  const appName = config.title ?? 'App';
  const refused = (failure: Parameters<typeof formatIssues>[0]) => (
    <ThumbnailStatus tone="error">
      <span className="whitespace-pre-line">{formatIssues(failure)}</span>
    </ThumbnailStatus>
  );
  /* A chat message, reflowed as a narrow window would; one taller than the card starts at its top. */
  const chat = (message: ReactNode) => (
    <div className="flex h-full bg-page px-4 py-3">
      <div className="my-auto w-full" style={{ zoom: 0.72 }}>
        {message}
      </div>
    </div>
  );
  switch (found.channel) {
    case 'email':
      return <EmailFace template={found.entry} config={config} scheme={scheme} width={width} />;
    case 'push': {
      const result = resolvePush(found.entry);
      if (!result.ok) return refused(result.failure);
      return (
        <PushFace
          appName={appName}
          title={result.push.title}
          body={result.push.body}
          scheme={scheme}
        />
      );
    }
    case 'discord': {
      const result = resolveDiscord(found.entry);
      if (!result.ok) return refused(result.failure);
      return chat(
        <DiscordPreview message={result.message} appName={appName} scheme={scheme} zoom={1} />
      );
    }
    case 'slack': {
      const result = resolveSlack(found.entry);
      if (!result.ok) return refused(result.failure);
      return chat(
        <SlackPreview message={result.message} appName={appName} scheme={scheme} zoom={1} />
      );
    }
  }
}

/** The subject its own `preview` props give it; one that refuses them says why in its window. */
function previewSubject(template: EmailTemplate): string | undefined {
  const prepared = prepareEmail(template);
  return prepared.ok ? prepared.email.subject : undefined;
}

function TemplateCard({
  item,
  config,
  scheme,
  onOpen,
}: {
  item: TemplateItem;
  config: ResolvedStudioConfig;
  scheme: 'light' | 'dark';
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { ref, width, near } = useWindow();
  const Icon = TEMPLATE_ICON[item.type];
  const { found } = item;
  const detail =
    item.description ?? (found?.channel === 'email' ? previewSubject(found.entry) : undefined);
  return (
    <div
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-2xl bg-card ring-1 ring-edge transition-shadow',
        'hover:ring-edge-strong has-[button:focus-visible]:ring-3 has-[button:focus-visible]:ring-accent-badge'
      )}
      style={superellipse}
    >
      <div
        ref={ref}
        inert
        className="overflow-hidden border-b border-border bg-page"
        style={{ height: WINDOW_HEIGHT }}
      >
        {found === undefined ? (
          <ThumbnailStatus>{t('emails.notRegistered')}</ThumbnailStatus>
        ) : (
          near && <Face found={found} config={config} scheme={scheme} width={width} />
        )}
      </div>
      <div className="flex items-start gap-2.5 px-4 py-3">
        <Icon className="mt-0.5 size-4 shrink-0 text-muted" strokeWidth={2} aria-hidden />
        <div className="min-w-0 flex-1 text-sm">
          {/* The button's area is the whole card: one target, and no document nested inside it. */}
          <button
            type="button"
            onClick={onOpen}
            className={cn(
              'block max-w-full truncate text-left font-medium outline-none after:absolute after:inset-0',
              item.name === undefined ? 'text-muted italic' : 'text-primary'
            )}
          >
            {displayName(item.name, t('common.untitled'))}
          </button>
          {detail !== undefined && <p className="mt-0.5 truncate text-muted">{detail}</p>}
        </div>
        {found === undefined && <Badge tone="amber">{t('emails.noContent')}</Badge>}
      </div>
    </div>
  );
}

/**
 * The templates as cards, each headed by the message it sends: people know a template by its look
 * before its name. As many across as fit; a preview renders when it comes near the viewport.
 */
export function TemplateCards({
  items,
  config,
  scheme,
  onOpen,
}: {
  items: TemplateItem[];
  config: ResolvedStudioConfig;
  scheme: 'light' | 'dark';
  onOpen: (item: TemplateItem) => void;
}) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-4">
      {items.map((item) => (
        <li key={`${item.channel}:${item.key}`} className="min-w-0">
          <TemplateCard item={item} config={config} scheme={scheme} onOpen={() => onOpen(item)} />
        </li>
      ))}
    </ul>
  );
}

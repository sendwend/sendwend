import { Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Badge, type BadgeTone } from '../../components/badge';
import { CHANNEL_ICON, TEMPLATE_ICON } from '../../components/channel-icon';
import type { MessageLogEntry, MessageLogStatus, MetricChannel } from '../../config';

/** The pieces of a message log row: where it landed, what it was about, who it went to, how it ended. */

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
export function ChannelGlyph({ channel }: { channel: string }) {
  const Icon =
    (CHANNEL_ICON as Record<string, (typeof CHANNEL_ICON)[MetricChannel] | undefined>)[channel] ??
    (channel.startsWith('push') ? TEMPLATE_ICON.push : TEMPLATE_ICON.email);
  return <Icon className="size-4 shrink-0 text-secondary" aria-hidden />;
}

/** Where a copy got to, with when each step happened on hover. */
export function StatusBadge({ entry }: { entry: MessageLogEntry }) {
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
export function Highlight({ text, words }: { text: string; words: readonly string[] }) {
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
export function Title({
  entry,
  words = [],
}: {
  entry: MessageLogEntry;
  words?: readonly string[];
}) {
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
export function Recipient({
  entry,
  words = [],
}: {
  entry: MessageLogEntry;
  words?: readonly string[];
}) {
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

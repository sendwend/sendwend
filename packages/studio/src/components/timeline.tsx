import { Link } from '@tanstack/react-router';
import type { TFunction } from 'i18next';
import {
  AlertTriangle,
  Ban,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Flag,
  LogIn,
  type LucideIcon,
  Mail,
  MailOpen,
  MousePointerClick,
  Smartphone,
  Trophy,
} from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TimelineItem } from '../config';
import { cn } from '../utils/cn';
import { Card, CardHeader } from './card';
import { TabList } from './tabs/tab-list';

/** How many entries show before "Show all". */
const FIRST = 40;

type Order = 'newest' | 'oldest';

/**
 * A person's activity, grouped by day, after Sendwend's console: each entry is a round icon on
 * a rail, a sentence ("Entered **Checkout Recovery**") and the time on the right. Its details stay folded until the row is clicked, then open as a
 * key / value table on a soft panel ending with the exact time. Newest first by default; the
 * header's segmented tabs switch to oldest first.
 */
export function Timeline({ items }: { items: TimelineItem[] }) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [all, setAll] = useState(false);
  const [order, setOrder] = useState<Order>('newest');
  /*
   * The source answers newest first, an effect above its cause at the same instant: reversed,
   * each cause comes before its effect. An entry keeps its place in the source as its key, so
   * the one that is open stays open whichever way round they are.
   */
  const newest = items.map((item, key) => ({ item, key }));
  const ordered = order === 'newest' ? newest : [...newest].reverse();
  const shown = all ? ordered : ordered.slice(0, FIRST);
  const dayOf = (iso: string) =>
    new Date(iso).toLocaleDateString(i18n.language, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  const days = new Map<string, typeof newest>();
  for (const entry of shown) {
    const day = dayOf(entry.item.at);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }

  return (
    <Card>
      <CardHeader
        title={t('timeline.title')}
        description={t('timeline.description', { count: items.length })}
        action={
          <TabList
            id={`${id}-order`}
            items={[
              { value: 'newest', label: t('timeline.newest') },
              { value: 'oldest', label: t('timeline.oldest') },
            ]}
            value={order}
            variant="segmented"
            size="sm"
            panel={false}
            label={t('timeline.order')}
            onChange={setOrder}
          />
        }
      />
      {items.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-secondary sm:px-5">
          {t('timeline.empty')}
        </div>
      ) : (
        <div className="flex flex-col gap-7 px-4 py-5 sm:px-5">
          {[...days.entries()].map(([day, list]) => (
            <section key={day}>
              <div className="mb-4 flex items-center gap-3">
                <h3 className="text-xs font-medium text-secondary">{day}</h3>
                <div className="flex-1 border-t" />
              </div>
              <ol>
                {list.map(({ item, key }, index) => (
                  <Entry key={key} item={item} last={index === list.length - 1} />
                ))}
              </ol>
            </section>
          ))}
          {items.length > FIRST && !all && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="self-start text-sm font-medium text-link hover:underline"
            >
              {t('timeline.showAll', { count: items.length })}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}

type Tone = 'neutral' | 'journey' | 'engaged' | 'good' | 'warn' | 'bad';

const TONE: Record<Tone, string> = {
  neutral: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300',
  journey: 'bg-sky-50 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  engaged: 'bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
  good: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  warn: 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  bad: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300',
};

interface Described {
  icon: LucideIcon;
  tone: Tone;
  /** Gray lead-in before the subject: "Entered", "Opened", … */
  verb?: string;
  subject: string;
  /** What the entry carried, shown as a key / value table when it is opened. */
  rows: [string, string | null][];
  /** A message copy that can be opened on its own page (the Messages page). */
  messageId?: string;
}

function Entry({ item, last }: { item: TimelineItem; last: boolean }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const described = describe(item, t);
  const rows = [
    ...described.rows,
    [t('timeline.rows.time'), new Date(item.at).toLocaleString(i18n.language)] as const,
  ].filter((row): row is [string, string] => row[1] !== null && row[1] !== '');
  const Icon = described.icon;
  return (
    <li className={cn('relative flex gap-3', !last && 'pb-5')}>
      {/* The rail joins this icon to the next one, a step darker than a border so it reads
          through the gap between entries. */}
      {!last && (
        <span
          aria-hidden
          className="absolute top-7 bottom-0 left-3.5 border-l border-gray-300 dark:border-gray-700"
        />
      )}
      <span
        className={cn(
          'flex size-7 shrink-0 items-center justify-center rounded-full',
          TONE[described.tone]
        )}
      >
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-selected"
        >
          <span className="min-w-0 flex-1 text-sm">
            {described.verb !== undefined && (
              <span className="text-secondary">{described.verb} </span>
            )}
            <span className="font-medium break-words">{described.subject}</span>
          </span>
          <time className="shrink-0 text-xs text-secondary tabular-nums" dateTime={item.at}>
            {new Date(item.at).toLocaleTimeString(i18n.language, {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </time>
          {open ? (
            <ChevronDown className="size-4 shrink-0 text-secondary" aria-hidden />
          ) : (
            <ChevronRight className="size-4 shrink-0 text-secondary" aria-hidden />
          )}
        </button>
        {open && (
          <dl
            id={id}
            className="-mx-2 mt-1 mb-2 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 divide-y divide-gray-200/70 rounded-lg bg-gray-50 text-xs dark:divide-gray-800 dark:bg-gray-900"
          >
            {rows.map(([key, value]) => (
              <div key={key} className="col-span-2 grid grid-cols-subgrid px-2 py-1.5">
                <dt className="whitespace-nowrap text-secondary">{key}</dt>
                <dd className="truncate font-mono" title={value}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {open && described.messageId !== undefined && (
          <Link
            to="/messages/$id"
            params={{ id: described.messageId }}
            className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-accent-text hover:underline"
          >
            {t('timeline.viewMessage')}
            <ChevronRight className="size-3.5" aria-hidden />
          </Link>
        )}
      </div>
    </li>
  );
}

type RowKey =
  | 'workflow'
  | 'instance'
  | 'status'
  | 'converted'
  | 'reason'
  | 'channel'
  | 'step'
  | 'device'
  | 'country'
  | 'automated'
  | 'userAgent'
  | 'url'
  | 'topic'
  | 'via'
  | 'platform'
  | 'token';

function describe(item: TimelineItem, t: TFunction): Described {
  const yes = (value: boolean) => (value ? t('timeline.yes') : t('timeline.no'));
  const row = (key: RowKey, value: string | null): [string, string | null] => [
    t(`timeline.rows.${key}`),
    value,
  ];
  switch (item.kind) {
    case 'event':
      return {
        icon: CircleDot,
        tone: 'neutral',
        subject: item.name,
        rows: Object.entries(item.payload).map(([key, value]) => [
          key,
          typeof value === 'string' ? value : JSON.stringify(value),
        ]),
      };
    case 'entered':
      return {
        icon: LogIn,
        tone: 'journey',
        verb: t('timeline.verbs.entered'),
        subject: item.name,
        rows: [row('workflow', item.workflow), row('instance', item.instanceId)],
      };
    case 'converted':
      return {
        icon: Trophy,
        tone: 'good',
        verb: t('timeline.verbs.converted'),
        subject: item.name,
        rows: [row('workflow', item.workflow)],
      };
    case 'finished':
      return {
        /* A conversion that did not end the run has an entry of its own, at its own time. */
        ...(item.status === 'goal'
          ? { icon: Trophy, tone: 'good' as const, verb: t('timeline.verbs.converted') }
          : { icon: Flag, tone: 'neutral' as const, verb: t('timeline.verbs.left') }),
        subject: item.name,
        rows: [
          row('workflow', item.workflow),
          row('status', item.status),
          row('converted', yes(item.converted)),
        ],
      };
    case 'message':
      return {
        icon: Mail,
        // A skip (no device, opted out) is not a failure: nothing was sent to fail
        tone: item.reason === null || item.status === 'skipped' ? 'neutral' : 'bad',
        verb: item.channel === 'email' ? t('timeline.verbs.email') : item.channel.replace('_', ' '),
        subject: item.template,
        rows: [
          row('status', item.status),
          row('reason', item.reason),
          row('channel', item.channel),
          row('workflow', item.workflow),
          row('step', item.nodeId),
        ],
        ...(item.messageId === undefined || item.status === 'skipped'
          ? {}
          : { messageId: item.messageId }),
      };
    case 'opened':
      return {
        icon: MailOpen,
        tone: 'engaged',
        verb: t('timeline.verbs.opened'),
        subject: item.template,
        rows: [
          row('device', device(item.userAgent)),
          row('country', item.country),
          row('channel', item.channel),
          row('automated', item.machine ? t('timeline.proxy') : t('timeline.no')),
          row('userAgent', item.userAgent),
        ],
      };
    case 'clicked':
      return {
        icon: MousePointerClick,
        tone: 'engaged',
        verb: t('timeline.verbs.clicked'),
        subject: item.template,
        rows: [
          row('url', item.url),
          row('automated', item.machine ? t('timeline.scanner') : t('timeline.no')),
        ],
      };
    case 'unsubscribed':
      return {
        icon: Ban,
        tone: 'warn',
        verb: t('timeline.verbs.unsubscribed'),
        subject: item.topic ?? t('timeline.everything'),
        rows: [row('topic', item.topic ?? t('timeline.all')), row('via', item.template)],
      };
    case 'device':
      return {
        icon: Smartphone,
        tone: 'neutral',
        verb: t('timeline.verbs.device'),
        subject: t('timeline.deviceSubject', { platform: item.platform }),
        rows: [row('platform', item.platform), row('token', item.token)],
      };
    case 'not_entered':
      return {
        icon: AlertTriangle,
        tone: 'warn',
        verb: t('timeline.verbs.notEntered'),
        subject: item.name,
        rows: [row('workflow', item.workflow), row('reason', item.reason)],
      };
  }
}

/** "iPhone · iOS 18.1" from a user agent, rather than the raw string. */
function device(userAgent: string | null): string | null {
  if (userAgent === null) return null;
  const ios = /iPhone OS (\d+)_(\d+)/.exec(userAgent);
  if (ios !== null) return `iPhone · iOS ${ios[1]}.${ios[2]}`;
  const mac = /Mac OS X (\d+)_(\d+)/.exec(userAgent);
  if (mac !== null) return `Mac · macOS ${mac[1]}.${mac[2]}`;
  const android = /Android (\d+)/.exec(userAgent);
  if (android !== null) return `Android ${android[1]}`;
  if (userAgent.includes('Windows')) return 'Windows';
  return userAgent.split(' (')[1]?.split(')')[0] ?? null;
}

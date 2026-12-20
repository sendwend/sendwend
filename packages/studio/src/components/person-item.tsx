import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Person } from '../config';
import { cn } from '../utils/cn';
import { AVATAR_HAIRLINE } from './avatar';
import { Badge } from './badge';
import { EmailStatusBadge, otherOptOuts } from './email-status';

/**
 * One person in a list, in the two shapes `PeopleList` draws, after Sendwend's console:
 * a table row from `md` up (`PersonRow`) and a compact row on a phone (`PersonItem`). Both are built from the same identity block and status badge.
 */

/** A person's display name: `name`, else first and last name, else the email, else the id. */
export function personName(person: Person): string {
  const props = person.properties ?? {};
  if (typeof props.name === 'string' && props.name !== '') return props.name;
  const parts = [props.first_name, props.last_name].filter(
    (part): part is string => typeof part === 'string' && part !== ''
  );
  if (parts.length > 0) return parts.join(' ');
  return person.email ?? person.id;
}

function initials(name: string): string {
  const letters = name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0))
    .join('')
    .slice(0, 2);
  return (letters === '' ? '?' : letters).toUpperCase();
}

/**
 * The person's picture when their profile has one (`properties.picture`, as the profile drawer
 * reads it); otherwise, or when it fails to load, their initials on the accent tint, as the
 * console draws a person.
 */
export function PersonAvatar({
  name,
  picture,
  size = 'md',
}: {
  name: string;
  picture?: unknown;
  size?: 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);
  const src = typeof picture === 'string' && picture !== '' ? picture : undefined;
  if (src !== undefined && !failed) {
    return (
      <span
        className={cn(
          'inline-flex shrink-0 bg-img',
          AVATAR_HAIRLINE,
          size === 'md' ? 'size-8' : 'size-14'
        )}
      >
        <img
          src={src}
          /* Decorative: the name beside it already says who this is. */
          alt=""
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      </span>
    );
  }
  return (
    <div
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center bg-accent-badge font-semibold text-accent-text',
        AVATAR_HAIRLINE,
        size === 'md' ? 'size-8 text-xs' : 'size-14 text-lg'
      )}
    >
      {initials(name)}
    </div>
  );
}

/** "3 h ago" in the interface's language, from an ISO timestamp. */
export function useAgo() {
  const { t, i18n } = useTranslation();
  const format = new Intl.RelativeTimeFormat(i18n.language, { numeric: 'auto' });
  return (iso: string | undefined): string => {
    if (iso === undefined) return t('people.never');
    const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (minutes < 1) return format.format(0, 'minute');
    if (minutes < 60) return format.format(-minutes, 'minute');
    const hours = Math.round(minutes / 60);
    if (hours < 48) return format.format(-hours, 'hour');
    return format.format(-Math.round(hours / 24), 'day');
  };
}

export function PersonRow({ person, onOpen }: { person: Person; onOpen: () => void }) {
  const { t } = useTranslation();
  const ago = useAgo();
  return (
    <tr className="cursor-pointer hover:bg-hover" onClick={onOpen}>
      <td className="px-5 py-2.5">
        {/* The row opens on a click anywhere; this button is the keyboard's way in. Capped at
            20rem, so one long name or email cannot widen the column for everyone: it truncates. */}
        <button
          type="button"
          className="block max-w-xs min-w-0 text-left focus:outline-none"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          <PersonIdentity person={person} />
        </button>
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-secondary">{ago(person.lastSeenAt)}</td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
        {person.journeys === undefined ? (
          <span className="text-secondary">—</span>
        ) : (
          <>
            {person.journeys.active > 0 ? (
              <span className="font-medium">
                {t('people.activeCount', { count: person.journeys.active })}
              </span>
            ) : (
              <span className="text-secondary">—</span>
            )}
            <span className="text-secondary"> / {person.journeys.total}</span>
          </>
        )}
      </td>
      <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
        {person.messages === undefined ? (
          <span className="text-secondary">—</span>
        ) : (
          <>
            {person.messages.sent}
            <span className="text-xs text-secondary">
              {' · '}
              {t('people.opened', { count: person.messages.opened })}
              {' · '}
              {t('people.clicked', { count: person.messages.clicked })}
            </span>
          </>
        )}
      </td>
      <td className="px-3 py-2.5">
        <div className="flex flex-wrap gap-1">
          {person.emailSubscription !== undefined && (
            <EmailStatusBadge subscription={person.emailSubscription} />
          )}
          {otherOptOuts(person.optedOut ?? [], person.emailSubscription).map((topic) => (
            <Badge key={topic} tone="amber">
              {topic}
            </Badge>
          ))}
        </div>
      </td>
      <td className="px-5 py-2.5">
        <PersonStatus person={person} />
      </td>
    </tr>
  );
}

export function PersonItem({ person, onOpen }: { person: Person; onOpen: () => void }) {
  const ago = useAgo();
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover focus:outline-none focus-visible:bg-hover"
      >
        <PersonIdentity person={person} detail={ago(person.lastSeenAt)} className="flex-1" />
        <PersonStatus person={person} />
      </button>
    </li>
  );
}

/** Avatar, name and email, plus an optional detail after the email. */
function PersonIdentity({
  person,
  detail,
  className,
}: {
  person: Person;
  detail?: ReactNode;
  className?: string;
}) {
  const { t } = useTranslation();
  const name = personName(person);
  return (
    <div className={cn('flex min-w-0 items-center gap-3', className)}>
      <PersonAvatar name={name} picture={person.properties?.picture} />
      <div className="min-w-0">
        <div className="truncate font-medium" title={name}>
          {name}
        </div>
        <div className="truncate text-xs text-secondary" title={person.email}>
          {person.email ?? t('people.noEmail')}
          {detail !== undefined && <> · {detail}</>}
        </div>
      </div>
    </div>
  );
}

export function PersonStatus({ person }: { person: Person }) {
  const { t } = useTranslation();
  const messages = person.messages;
  // A source that only knows their profile cannot say they are idle
  if (messages === undefined && person.journeys === undefined) return null;
  // Nothing they were meant to get reached them: every copy undelivered, every push skipped for
  // want of a device (an opt-out is theirs to make, and shows as one)
  const attempts = (messages?.sent ?? 0) + (messages?.noDevice ?? 0);
  if (
    messages !== undefined &&
    attempts > 0 &&
    (messages.undelivered ?? 0) + (messages.noDevice ?? 0) === attempts
  ) {
    return <Badge tone="red">{t('people.status.unreachable')}</Badge>;
  }
  if ((person.journeys?.active ?? 0) > 0) {
    return <Badge tone="green">{t('people.status.inJourney')}</Badge>;
  }
  return <Badge>{t('people.status.idle')}</Badge>;
}

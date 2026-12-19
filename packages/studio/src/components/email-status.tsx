import { useTranslation } from 'react-i18next';
import type { EmailSubscription, EmailSubscriptionStatus } from '../config';
import { Badge, type BadgeTone } from './badge';

const TONE: Record<EmailSubscriptionStatus, BadgeTone> = {
  unsubscribed: 'amber',
  subscribed: 'green',
  unknown: 'gray',
};

/**
 * A person's email status as a badge, its one-sentence reason as the tooltip. Unknown is drawn
 * apart from subscribed: nothing recorded says they want email.
 */
export function EmailStatusBadge({ subscription }: { subscription: EmailSubscription }) {
  const { t, i18n } = useTranslation();
  const since =
    subscription.since === undefined
      ? ''
      : ` (${t('people.emailStatus.since', {
          date: new Date(subscription.since).toLocaleDateString(i18n.language),
        })})`;
  return (
    <span title={`${t(`people.emailStatus.hint.${subscription.status}`)}${since}`}>
      <Badge tone={TONE[subscription.status]}>
        {t(`people.emailStatus.${subscription.status}`)}
      </Badge>
    </span>
  );
}

/**
 * The profile says `unsubscribed: true` while Sendwend holds no opt-out: the import brought the
 * flag but not the unsubscribe, and the engine would still send.
 */
export function ProfileConflictBadge({ subscription }: { subscription: EmailSubscription }) {
  const { t } = useTranslation();
  if (subscription.profileFlag !== true || subscription.status === 'unsubscribed') return null;
  return (
    <span title={t('people.emailStatus.profileConflictHint')}>
      <Badge tone="red">{t('people.emailStatus.profileConflict')}</Badge>
    </span>
  );
}

/**
 * What else they opted out of: the topics, and a channel switched off as a whole other than
 * email. The opt-out of all email is listed as `email` (`coalesce(topic, channel)`); with a status
 * to show it is the status badge instead.
 */
export function otherOptOuts(optedOut: readonly string[], status: EmailSubscription | undefined) {
  // Only an unsubscribed person has the channel-wide row, and it is listed once; any other
  // `email` entry is a topic of that name, which stays.
  if (status?.status !== 'unsubscribed') return [...optedOut];
  const index = optedOut.indexOf('email');
  return index === -1 ? [...optedOut] : optedOut.filter((_, i) => i !== index);
}

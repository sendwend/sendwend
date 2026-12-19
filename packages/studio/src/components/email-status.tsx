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
 * apart from subscribed: with no address, there is nowhere to send.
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

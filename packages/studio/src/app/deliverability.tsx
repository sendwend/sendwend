import { useQueries } from '@tanstack/react-query';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { EmailTemplate } from 'sendwend';
import { Badge, type BadgeTone } from '../components/badge';
import type {
  DeliverabilityReport,
  DeliverabilityTotals,
  DomainAuth,
  DomainCheck,
  StatsSource,
} from '../config';
import { cn } from '../utils/cn';
import { studioGet } from './studio';
import { Trends } from './trends';

/**
 * Null: nothing sent (or delivered) to measure against, or no count reported, neither of which is
 * a zero rate.
 */
const share = (part: number | null, whole: number) =>
  part === null || whole === 0 ? null : part / whole;

/** Hard and soft together; soft alone may go unreported (only Cloudflare lists them). */
const bounceRate = (row: DeliverabilityTotals) =>
  share(row.bouncedHard === null ? null : row.bouncedHard + (row.bouncedSoft ?? 0), row.sent);
const hardBounceRate = (row: DeliverabilityTotals) => share(row.bouncedHard, row.sent);
const softBounceRate = (row: DeliverabilityTotals) => share(row.bouncedSoft, row.sent);
const complaintRate = (row: DeliverabilityTotals) => share(row.complained, row.delivered);
const unsubscribeRate = (row: DeliverabilityTotals) => share(row.unsubscribed, row.delivered);

/**
 * The lines mailbox providers hold a sender to. Hard bounces are what SES rates a sender on (it
 * reviews an account from 5% and may pause it from 10%); complaints are what Gmail and Yahoo do
 * (stay under 0.1%, never reach 0.3%). Below the first mark of both is good, past the second of
 * either is a risk, anything between is worth watching.
 */
export const LIMITS = {
  hardBounce: { watch: 0.02, risk: 0.05 },
  complaint: { watch: 0.001, risk: 0.003 },
} as const;

export type Standing = 'good' | 'watch' | 'risk';

type Limit = { watch: number; risk: number };
const levelOf = (value: number | null, limit: Limit): Standing | null =>
  value === null ? null : value >= limit.risk ? 'risk' : value >= limit.watch ? 'watch' : 'good';

const RANK: Record<Standing, number> = { good: 0, watch: 1, risk: 2 };

export function standing(totals: DeliverabilityTotals): Standing | null {
  const levels = [
    levelOf(hardBounceRate(totals), LIMITS.hardBounce),
    levelOf(complaintRate(totals), LIMITS.complaint),
  ].filter((level) => level !== null);
  if (levels.length === 0) return null;
  return levels.reduce((worst, level) => (RANK[level] > RANK[worst] ? level : worst));
}

const TONE: Record<Standing, BadgeTone> = { good: 'green', watch: 'amber', risk: 'red' };

/** Rates this small need a second decimal: 0.04% and 0.4% are a world apart for complaints. */
const fine = (value: number) => `${(value * 100).toFixed(2)}%`;
/** A limit as the providers write it: 5%, 0.3%. */
const limit = (value: number) => `${Number((value * 100).toFixed(2))}%`;

/** `Name <hello@acme.io>`, `hello@acme.io` or `{ email }` → `acme.io`. */
export function domainOf(address: EmailTemplate['from']): string | undefined {
  const raw = typeof address === 'string' ? address : address.email;
  const email = /<([^>]+)>/.exec(raw)?.[1] ?? raw;
  const at = email.lastIndexOf('@');
  return at === -1
    ? undefined
    : email
        .slice(at + 1)
        .trim()
        .toLowerCase() || undefined;
}

/** Every domain the email templates send from, sorted. */
export function senderDomains(emails: Record<string, EmailTemplate>): string[] {
  const domains = Object.values(emails)
    .map((template) => domainOf(template.from))
    .filter((domain) => domain !== undefined);
  return [...new Set(domains)].sort();
}

/** One thing to act on, worst first. */
interface Alert {
  level: 'watch' | 'risk';
  text: string;
}

const CHECK_TONE: Record<DomainCheck['status'], BadgeTone> = {
  pass: 'green',
  warn: 'amber',
  fail: 'red',
  unknown: 'gray',
};

function Alerts({ alerts }: { alerts: Alert[] }) {
  if (alerts.length === 0) return null;
  return (
    <ul className="mb-3 space-y-2" aria-label="alerts">
      {alerts.map((alert) => {
        const Icon = alert.level === 'risk' ? CircleAlert : TriangleAlert;
        return (
          <li
            key={alert.text}
            className={cn(
              'flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-sm',
              alert.level === 'risk'
                ? 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200'
                : 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
            )}
          >
            <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{alert.text}</span>
          </li>
        );
      })}
    </ul>
  );
}

const PROVIDER_NAME: Record<NonNullable<DeliverabilityReport['feedback']>['provider'], string> = {
  resend: 'Resend',
  cloudflare: 'Cloudflare Email Service',
  ses: 'Amazon SES',
};

/**
 * Where the bounces and complaints came from, or why there are none: no provider configured, or
 * a key that may send but not read the suppression list. A hint, not an error: the rest of the
 * section stands.
 */
function FeedbackNote({ report }: { report: DeliverabilityReport }) {
  const { t } = useTranslation();
  const { feedback } = report;
  const unknown = report.totals.bouncedHard === null || report.totals.complained === null;
  if (feedback === undefined && !unknown) return null;
  const text =
    feedback === undefined
      ? t('home.deliverability.feedback.none')
      : feedback.status === 'ok'
        ? t(
            feedback.truncated === true
              ? 'home.deliverability.feedback.truncated'
              : 'home.deliverability.feedback.ok',
            { provider: PROVIDER_NAME[feedback.provider] }
          )
        : t(`home.deliverability.feedback.${feedback.status}.${feedback.provider}`);
  return (
    <p
      className={cn(
        'mt-2 px-1 text-xs',
        feedback?.status === 'forbidden' || feedback?.status === 'failed'
          ? 'text-amber-700 dark:text-amber-300'
          : 'text-secondary'
      )}
      title={feedback?.message}
    >
      {text}
    </p>
  );
}

/**
 * Home's Deliverability section: whether the mail lands. What needs acting on first (a rate past
 * a provider's limit, a domain missing a record), then the standing against those limits, the
 * rates behind it day by day, the suppression list they feed, and the DNS of every domain the
 * templates send from. The DNS half needs no stats source: the dev server looks it up.
 */
export function Deliverability({
  source,
  emails,
}: {
  source: StatsSource['deliverability'];
  emails: Record<string, EmailTemplate>;
}) {
  const { t } = useTranslation();
  const none = t('home.deliverability.nothingSent');
  const domains = senderDomains(emails);

  const dnsQueries = useQueries({
    queries: domains.map((domain) => ({
      queryKey: ['domain-auth', domain],
      queryFn: () => studioGet<DomainAuth>('/__studio/domain-auth', { domain }),
      staleTime: 5 * 60_000,
    })),
  });

  const dnsAlerts: Alert[] = dnsQueries.flatMap(({ data }) => {
    if (data === undefined) return [];
    return (['spf', 'dkim', 'dmarc'] as const).flatMap((check): Alert[] =>
      data[check].status === 'fail'
        ? [
            {
              level: 'risk',
              text: t(`home.deliverability.alerts.${check}`, {
                domain: data.domain,
                reason: t(`home.deliverability.reason.${data[check].reason ?? 'missing'}`),
              }),
            },
          ]
        : []
    );
  });

  const rateAlerts = (totals: DeliverabilityTotals): Alert[] => {
    const out: Alert[] = [];
    const hard = hardBounceRate(totals);
    const hardLevel = levelOf(hard, LIMITS.hardBounce);
    if (hard !== null && (hardLevel === 'watch' || hardLevel === 'risk')) {
      out.push({
        level: hardLevel,
        text: t('home.deliverability.alerts.bounce', {
          rate: fine(hard),
          limit: limit(LIMITS.hardBounce[hardLevel]),
        }),
      });
    }
    const complaint = complaintRate(totals);
    const complaintLevel = levelOf(complaint, LIMITS.complaint);
    if (complaint !== null && (complaintLevel === 'watch' || complaintLevel === 'risk')) {
      out.push({
        level: complaintLevel,
        text: t('home.deliverability.alerts.complaint', {
          rate: fine(complaint),
          limit: limit(LIMITS.complaint[complaintLevel]),
        }),
      });
    }
    return out;
  };

  const sorted = (alerts: Alert[]) => [...alerts].sort((a, b) => RANK[b.level] - RANK[a.level]);

  const reputation = (totals: DeliverabilityTotals | undefined) => {
    const verdict = totals === undefined ? null : standing(totals);
    const hard = totals === undefined ? null : hardBounceRate(totals);
    const complaint = totals === undefined ? null : complaintRate(totals);
    return (
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-card px-4 py-2.5 ring-1 ring-edge">
        <span className="text-sm font-medium">{t('home.deliverability.reputation')}</span>
        {verdict === null ? (
          <span className="text-sm text-secondary">
            {totals === undefined
              ? '—'
              : totals.sent > 0
                ? t('home.deliverability.notReported')
                : none}
          </span>
        ) : (
          <>
            <Badge tone={TONE[verdict]}>{t(`home.deliverability.standing.${verdict}`)}</Badge>
            <span className="text-sm text-secondary">
              {t('home.deliverability.limits', {
                bounce: hard === null ? '—' : fine(hard),
                bounceLimit: limit(LIMITS.hardBounce.risk),
                complaint: complaint === null ? '—' : fine(complaint),
                complaintLimit: limit(LIMITS.complaint.risk),
              })}
            </span>
          </>
        )}
      </div>
    );
  };

  const check = (result: DomainCheck | undefined, label: string): ReactNode => (
    <div className="min-w-0">
      <div className="flex items-center gap-2">
        <span className="text-xs text-secondary">{label}</span>
        {result === undefined ? (
          <Badge>{'—'}</Badge>
        ) : (
          <Badge tone={CHECK_TONE[result.status]}>
            {t(`home.deliverability.check.${result.status}`)}
          </Badge>
        )}
      </div>
      {result !== undefined && (
        <p
          className={cn(
            'mt-1 truncate text-xs text-secondary',
            result.status === 'pass' && result.selector === undefined && 'font-mono'
          )}
          title={result.record}
        >
          {result.status === 'pass' && result.selector !== undefined
            ? t('home.deliverability.selector', { selector: result.selector })
            : result.status !== 'pass' && result.reason !== undefined
              ? t(`home.deliverability.reason.${result.reason}`)
              : (result.record ?? '')}
        </p>
      )}
    </div>
  );

  const domainsPanel =
    domains.length === 0 ? null : (
      <div className="mt-3">
        <h3 className="mb-2 text-sm font-medium">{t('home.deliverability.domains')}</h3>
        <ul className="space-y-2">
          {domains.map((domain, index) => {
            const query = dnsQueries[index];
            const data = query.data;
            return (
              <li
                key={domain}
                className="grid gap-x-6 gap-y-3 rounded-2xl bg-card px-4 py-3 ring-1 ring-edge md:grid-cols-[minmax(0,1.2fr)_repeat(3,minmax(0,1fr))]"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{domain}</div>
                  <div className="mt-1 text-xs text-secondary">
                    {query.isError
                      ? t('home.deliverability.lookupFailed')
                      : data === undefined
                        ? t('home.deliverability.lookingUp')
                        : t('home.deliverability.checkedAt', {
                            time: new Date(data.checkedAt).toLocaleTimeString(undefined, {
                              hour: '2-digit',
                              minute: '2-digit',
                            }),
                          })}
                  </div>
                </div>
                {check(data?.spf, 'SPF')}
                {check(data?.dkim, 'DKIM')}
                {check(data?.dmarc, 'DMARC')}
              </li>
            );
          })}
        </ul>
      </div>
    );

  if (source === undefined) {
    return (
      <section>
        <div className="mb-4">
          <h2 className="text-lg font-semibold tracking-tight">{t('home.deliverability.title')}</h2>
          <p className="mt-1 text-sm text-secondary">{t('home.deliverability.subtitle')}</p>
        </div>
        <Alerts alerts={dnsAlerts} />
        {domainsPanel}
      </section>
    );
  }

  return (
    <section>
      <Trends<DeliverabilityTotals, DeliverabilityReport>
        title={t('home.deliverability.title')}
        subtitle={t('home.deliverability.subtitle')}
        queryKey={['deliverability']}
        source={source}
        columns={4}
        summary={(report) => (
          <>
            <Alerts
              alerts={sorted([
                ...(report === undefined ? [] : rateAlerts(report.totals)),
                ...dnsAlerts,
              ])}
            />
            {reputation(report?.totals)}
            {report !== undefined && <FeedbackNote report={report} />}
          </>
        )}
        cards={[
          {
            label: t('home.deliverability.bounceRate'),
            read: bounceRate,
            format: fine,
            lowerIsBetter: true,
            none: t('home.deliverability.notReported'),
            lines: [
              { label: t('home.deliverability.bounced'), read: bounceRate },
              { label: t('home.deliverability.hard'), read: hardBounceRate },
              { label: t('home.deliverability.soft'), read: softBounceRate },
            ],
          },
          {
            label: t('home.deliverability.complaintRate'),
            read: complaintRate,
            format: fine,
            lowerIsBetter: true,
            none: t('home.deliverability.notReported'),
          },
          {
            label: t('home.deliverability.unsubscribeRate'),
            read: unsubscribeRate,
            format: fine,
            lowerIsBetter: true,
            none,
          },
          {
            label: t('home.deliverability.suppressed'),
            read: (row) => row.suppressed,
            lowerIsBetter: true,
            floating: true,
          },
        ]}
      />
      {domainsPanel}
    </section>
  );
}

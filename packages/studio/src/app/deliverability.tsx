import {
  FloatingFocusManager,
  FloatingPortal,
  type ReferenceType,
  autoUpdate,
  flip,
  offset,
  shift,
  size,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { ChevronDown, CircleAlert, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { EmailTemplate } from 'sendwend';
import { Badge, type BadgeTone } from '../components/badge';
import { Button } from '../components/button';
import { superellipse } from '../components/corner-shape';
import { lastDays } from '../components/date-range';
import type {
  DeliverabilityReport,
  DeliverabilityTotals,
  DomainAuth,
  DomainCheck,
  StatsSource,
} from '../config';
import { cn } from '../utils/cn';
import { studioGet } from './studio';
import { DEFAULT_RANGE, Trends } from './trends';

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
    <ul className="space-y-2">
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
 * Where the bounces and complaints came from, or why there are none: no provider configured, a
 * key that may send but not read the suppression list, or a provider that did not answer.
 */
function feedbackText(report: DeliverabilityReport, t: TFunction): string | undefined {
  const { feedback, totals } = report;
  if (feedback === undefined) {
    return totals.bouncedHard === null || totals.complained === null
      ? t('home.deliverability.feedback.none')
      : undefined;
  }
  if (feedback.status !== 'ok') {
    return t(`home.deliverability.feedback.${feedback.status}.${feedback.provider}`);
  }
  return t(
    feedback.truncated === true
      ? 'home.deliverability.feedback.truncated'
      : 'home.deliverability.feedback.ok',
    { provider: PROVIDER_NAME[feedback.provider] }
  );
}

const CHECKS = ['spf', 'dkim', 'dmarc'] as const;

/** The DNS of every domain the templates send from. The section and the banner share the lookups. */
function useDomainAuth(emails: Record<string, EmailTemplate>) {
  const domains = senderDomains(emails);
  const queries = useQueries({
    queries: domains.map((domain) => ({
      queryKey: ['domain-auth', domain],
      queryFn: () => studioGet<DomainAuth>('/__studio/domain-auth', { domain }),
      staleTime: 5 * 60_000,
    })),
  });
  return domains.map((domain, index) => ({ domain, query: queries[index] }));
}

type DomainRow = ReturnType<typeof useDomainAuth>[number];

/** Something not set up yet: `short` is the banner's, `text` says what to do about it. */
interface SetupAlert extends Alert {
  short: string;
}

interface SetupProps {
  source: StatsSource['deliverability'];
  emails: Record<string, EmailTemplate>;
}

/**
 * What Home's banner and status button both read: the DNS of the sending domains, the rates of
 * the last 30 days, and what is not set up yet (a record that is missing or broken, or a key that
 * may not read the suppression list). A DKIM key that was not found is not on that list: it may
 * sit under a selector nobody listed.
 */
function useSetup({ source, emails }: SetupProps) {
  const { t } = useTranslation();
  const rows = useDomainAuth(emails);
  /* The section's own first request, shared through the cache. */
  const range = lastDays(Number(DEFAULT_RANGE));
  const { data: report } = useQuery({
    queryKey: ['deliverability', range.from, range.to],
    queryFn: async () => (await source?.(range)) ?? null,
    enabled: source !== undefined,
  });

  const alerts = rows.flatMap(({ query: { data } }) =>
    data === undefined
      ? []
      : CHECKS.filter((check) => data[check].status === 'fail').map((check): SetupAlert => {
          const reason = t(`home.deliverability.reason.${data[check].reason ?? 'missing'}`);
          return {
            level: 'risk',
            short: t('home.deliverability.banner.record', {
              domain: data.domain,
              check: check.toUpperCase(),
              reason,
            }),
            text: t(`home.deliverability.alerts.${check}`, { domain: data.domain, reason }),
          };
        })
  );
  if (report?.feedback?.status === 'forbidden') {
    const text = feedbackText(report, t);
    if (text !== undefined) {
      alerts.push({
        level: 'watch',
        short: t('home.deliverability.banner.forbidden', {
          provider: PROVIDER_NAME[report.feedback.provider],
        }),
        text,
      });
    }
  }
  return { rows, report, alerts };
}

/**
 * A strip across the very top of Home while sending is not fully set up; nothing once it is. It
 * says what in a few words, and `onOpen` opens the status, which says what to do.
 */
export function DeliverabilityBanner({ onOpen, ...props }: SetupProps & { onOpen: () => void }) {
  const { t } = useTranslation();
  const { alerts } = useSetup(props);
  if (alerts.length === 0) return null;
  const risk = alerts.some((alert) => alert.level === 'risk');
  const Icon = risk ? CircleAlert : TriangleAlert;
  return (
    <div
      role="status"
      className={cn(
        'mb-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-6 py-2.5 text-sm md:mb-0',
        risk
          ? 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200'
          : 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200'
      )}
    >
      <span className="flex items-start gap-2">
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
        {alerts.length === 1
          ? alerts[0].short
          : t('home.deliverability.banner.several', { count: alerts.length })}
      </span>
      <button
        type="button"
        onClick={onOpen}
        className="rounded-sm font-medium underline underline-offset-2 outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30"
      >
        {t('home.deliverability.banner.open')}
      </button>
    </div>
  );
}

function Check({ label, result }: { label: string; result: DomainCheck | undefined }) {
  const { t } = useTranslation();
  const detail =
    result === undefined
      ? ''
      : result.status === 'pass' && result.selector !== undefined
        ? t('home.deliverability.selector', { selector: result.selector })
        : result.status !== 'pass' && result.reason !== undefined
          ? t(`home.deliverability.reason.${result.reason}`)
          : (result.record ?? '');
  return (
    <div className="grid grid-cols-[3.25rem_4.75rem_minmax(0,1fr)] items-baseline gap-x-2 text-xs">
      <dt className="text-secondary">{label}</dt>
      <dd>
        {result === undefined ? (
          <Badge>{'—'}</Badge>
        ) : (
          <Badge tone={CHECK_TONE[result.status]}>
            {t(`home.deliverability.check.${result.status}`)}
          </Badge>
        )}
      </dd>
      <dd
        className={cn(
          'text-secondary',
          result?.status === 'pass' && result.selector === undefined && 'truncate font-mono'
        )}
        title={result?.record ?? detail}
      >
        {detail}
      </dd>
    </div>
  );
}

function Domains({ rows }: { rows: DomainRow[] }) {
  const { t } = useTranslation();
  return (
    <div className="p-4">
      <h3 className="text-sm font-medium">{t('home.deliverability.domains')}</h3>
      <ul className="mt-3 space-y-4">
        {rows.map(({ domain, query: { data, isError } }) => (
          <li key={domain}>
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-xs font-medium">{domain}</span>
              <span className="shrink-0 text-xs text-secondary">
                {isError
                  ? t('home.deliverability.lookupFailed')
                  : data === undefined
                    ? t('home.deliverability.lookingUp')
                    : t('home.deliverability.checkedAt', {
                        time: new Date(data.checkedAt).toLocaleTimeString(undefined, {
                          hour: '2-digit',
                          minute: '2-digit',
                        }),
                      })}
              </span>
            </div>
            <dl className="mt-2 space-y-2">
              {CHECKS.map((check) => (
                <Check key={check} label={check.toUpperCase()} result={data?.[check]} />
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A button that opens what stands behind its badge. */
function DetailsPopover({
  label,
  badge,
  open,
  setOpen,
  children,
}: {
  label: string;
  badge?: ReactNode;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
}) {
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: 'bottom-end',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply: ({ availableHeight, elements }) => {
          elements.floating.style.maxHeight = `${availableHeight}px`;
        },
      }),
    ],
  });
  /* Taken out of `refs` here, as Menu does: they are callbacks, not refs read during render. */
  const {
    setFloating,
    setReference,
  }: {
    setFloating: (this: void, node: HTMLElement | null) => void;
    setReference: (this: void, node: ReferenceType | null) => void;
  } = refs;
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context),
    useDismiss(context),
    useRole(context, { role: 'dialog' }),
  ]);
  return (
    <>
      <Button
        ref={setReference}
        size="xs"
        variant="outline"
        className="h-8 gap-2 rounded-lg"
        {...getReferenceProps()}
      >
        {label}
        {badge}
        <ChevronDown size={14} strokeWidth={2} className="text-secondary" aria-hidden />
      </Button>
      {open && (
        <FloatingPortal>
          <FloatingFocusManager context={context} modal={false} initialFocus={-1}>
            <div
              ref={setFloating}
              style={{ ...floatingStyles, ...superellipse }}
              className="z-50 flex w-112 max-w-[calc(100vw-16px)] flex-col divide-y divide-border overflow-y-auto rounded-2xl border border-transparent bg-card shadow-lg ring-1 ring-edge outline-hidden"
              aria-label={label}
              {...getFloatingProps()}
            >
              {children}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}

const BAR: Record<Standing, string> = {
  good: 'bg-emerald-500',
  watch: 'bg-amber-500',
  risk: 'bg-red-500',
};

/** One rate against the limit a provider holds it to: the bar is full at the limit. */
function Held({
  label,
  hint,
  value,
  mark,
}: {
  label: string;
  hint: string;
  value: number | null;
  mark: Limit;
}) {
  const { t } = useTranslation();
  const level = levelOf(value, mark);
  return (
    <div className="text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <dt className="min-w-0">
          <span className="font-medium">{label}</span>{' '}
          <span className="text-secondary">{hint}</span>
        </dt>
        <dd className="flex shrink-0 items-baseline gap-2">
          <span className="font-medium tabular-nums">{value === null ? '—' : fine(value)}</span>
          {level !== null && (
            <Badge tone={TONE[level]}>{t(`home.deliverability.standing.${level}`)}</Badge>
          )}
        </dd>
      </div>
      <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-selected">
        {value !== null && level !== null && (
          <div
            className={cn('h-full rounded-full', BAR[level])}
            style={{ width: `${Math.min(value / mark.risk, 1) * 100}%` }}
          />
        )}
      </div>
    </div>
  );
}

/**
 * Sending in one word, at Home's top right: how many things are left to set up, else the standing
 * over the last 30 days. The numbers and the DNS behind it open from there, since they stop
 * mattering once set up.
 */
export function DeliverabilityStatus({
  open,
  setOpen,
  ...props
}: SetupProps & {
  /** Held by the page, since the banner opens it too. */
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const { rows, report, alerts } = useSetup(props);
  if (props.source === undefined && rows.length === 0) return null;
  const totals = report?.totals;
  const verdict = totals === undefined ? null : standing(totals);
  const from = report?.feedback?.status === 'ok' ? feedbackText(report, t) : undefined;
  const badge =
    alerts.length > 0 ? (
      <Badge tone={alerts.some((alert) => alert.level === 'risk') ? 'red' : 'amber'}>
        {t('home.deliverability.toFix', { count: alerts.length })}
      </Badge>
    ) : (
      verdict !== null && (
        <Badge tone={TONE[verdict]}>{t(`home.deliverability.standing.${verdict}`)}</Badge>
      )
    );
  return (
    <DetailsPopover
      label={t('home.deliverability.status')}
      badge={badge}
      open={open}
      setOpen={setOpen}
    >
      {alerts.length > 0 && (
        <div className="p-4">
          <Alerts alerts={alerts} />
        </div>
      )}
      {totals !== undefined && (
        <div className="p-4">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-sm font-medium">{t('home.deliverability.reputation')}</h3>
            <span className="text-xs text-secondary">
              {t('home.deliverability.lastDays', { count: Number(DEFAULT_RANGE) })}
            </span>
          </div>
          {verdict === null ? (
            <p className="mt-1 text-xs text-secondary">
              {totals.sent > 0
                ? t('home.deliverability.notReported')
                : t('home.deliverability.nothingSent')}
            </p>
          ) : (
            <dl className="mt-3 space-y-4">
              <Held
                label={t('home.deliverability.hardBounces')}
                hint={t('home.deliverability.bounceLimit', {
                  limit: limit(LIMITS.hardBounce.risk),
                })}
                value={hardBounceRate(totals)}
                mark={LIMITS.hardBounce}
              />
              <Held
                label={t('home.deliverability.complaints')}
                hint={t('home.deliverability.complaintLimit', {
                  limit: limit(LIMITS.complaint.risk),
                })}
                value={complaintRate(totals)}
                mark={LIMITS.complaint}
              />
            </dl>
          )}
          {from !== undefined && <p className="mt-3 text-xs text-secondary">{from}</p>}
        </div>
      )}
      {rows.length > 0 && <Domains rows={rows} />}
    </DetailsPopover>
  );
}

/**
 * Home's Deliverability section: whether the mail lands. A rate past a provider's limit first,
 * then the rates day by day and the suppression list they feed. What is not set up is
 * `DeliverabilityBanner`'s, and the standing `DeliverabilityStatus`'s.
 */
export function Deliverability({ source }: { source: NonNullable<StatsSource['deliverability']> }) {
  const { t } = useTranslation();
  const none = t('home.deliverability.nothingSent');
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

  return (
    <section>
      <Trends<DeliverabilityTotals, DeliverabilityReport>
        title={t('home.deliverability.title')}
        subtitle={t('home.deliverability.subtitle')}
        queryKey={['deliverability']}
        source={source}
        columns={4}
        summary={(report) => {
          if (report === undefined) return null;
          /* A key without the permission is the banner's; one that works needs no word here. */
          const status = report.feedback?.status;
          const text =
            status === undefined || status === 'failed' ? feedbackText(report, t) : undefined;
          return (
            <>
              <Alerts alerts={sorted(rateAlerts(report.totals))} />
              {text !== undefined && (
                <p
                  className={cn(
                    'text-xs',
                    status === 'failed' ? 'text-amber-700 dark:text-amber-300' : 'text-secondary'
                  )}
                  title={report.feedback?.message}
                >
                  {text}
                </p>
              )}
            </>
          );
        }}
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
    </section>
  );
}

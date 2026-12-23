import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkflowIR } from 'sendwend';
import type { WorkflowReport } from '../config';
import { cn } from '../utils/cn';
import { displayName } from '../utils/label';
import { Badge } from './badge';
import { triggerLabel } from './layout';
import { Spark } from './spark';

/**
 * The workflows list: a card per definition, as many across as fit at 24rem each (the four
 * figures and their 14-day sparks need about that), so a wide screen shows three or four. Each card says what starts
 * the workflow, then its funnel from the stats source (entered, delivered, opened, converted),
 * each figure over a line of its last 14 days. Badges carry its status (`workflow({ status })`)
 * and what needs attention: runs that failed, and how many people are in flight.
 */
export interface WorkflowListProps {
  /** Local definitions, keyed by the id used in the URL. */
  items: { key: string; ir: WorkflowIR }[];
  reports?: WorkflowReport[];
  onOpen: (key: string) => void;
  /** The badge in place of the workflow's state, where the page says it its own way (a broadcast's launch). */
  stateBadge?: (ir: WorkflowIR) => ReactNode;
}

const compact = (value: number) =>
  value >= 1000
    ? `${(value / 1000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}k`
    : `${value}`;

const rate = (part: number | undefined, whole: number | undefined) =>
  part === undefined || whole === undefined || whole === 0
    ? '—'
    : `${Math.round((part / whole) * 100)}%`;

/** Days per spark: two weeks fit a quarter of a half-width card. */
const SPARK_DAYS = 14;

type Column = 'entered' | 'delivered' | 'opened' | 'converted';
const COLUMNS: readonly Column[] = ['entered', 'delivered', 'opened', 'converted'];

/** A column's daily series; Opened is the daily open rate, so its line reads like its figure. */
function sparkOf(report: WorkflowReport | undefined, column: Column): number[] {
  const series = report?.series;
  if (column !== 'opened') return series?.[column] ?? [];
  const delivered = series?.delivered ?? [];
  return (series?.opened ?? []).map((opened, index) => {
    const sent = delivered[index] ?? 0;
    return sent === 0 ? 0 : opened / sent;
  });
}

/**
 * Where a workflow stands, as customer.io names it: a Draft is not live yet; Running takes new
 * entries; a stopped one is Stopping while journeys are still in it and Stopped once they have
 * all ended; an Archived one is stopped and kept only for its history. Without numbers nobody
 * knows whether anyone is left, so a stopped one reads Stopped.
 */
export const WORKFLOW_STATES = ['running', 'draft', 'stopping', 'stopped', 'archived'] as const;
export type WorkflowState = (typeof WORKFLOW_STATES)[number];

export function workflowState(ir: WorkflowIR, active: number): WorkflowState {
  if (ir.status === 'draft' || ir.status === 'archived') return ir.status;
  if (ir.status !== 'stopped') return 'running';
  return active > 0 ? 'stopping' : 'stopped';
}

const STATE_TONE = {
  draft: 'gray',
  running: 'green',
  stopping: 'red',
  stopped: 'amber',
  archived: 'violet',
} as const;

export function WorkflowStateBadge({ state }: { state: WorkflowState }) {
  const { t } = useTranslation();
  return (
    <Badge tone={STATE_TONE[state]}>
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {t(`workflows.state.${state}`)}
    </Badge>
  );
}

export function WorkflowList({ items, reports, onOpen, stateBadge }: WorkflowListProps) {
  const { t } = useTranslation();
  /* Reported on and not in the report: nobody has entered it yet. Without a report, not known. */
  const none = reports === undefined ? '—' : '0';
  const byId = new Map((reports ?? []).map((report) => [report.id, report]));

  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,24rem),1fr))] gap-3">
      {items.map(({ key, ir }) => {
        const report = byId.get(ir.id);
        const values: Record<Column, string> = {
          entered: report === undefined ? none : compact(report.entered),
          delivered:
            report === undefined
              ? none
              : report.delivered === undefined
                ? '—'
                : compact(report.delivered),
          opened: rate(report?.opened, report?.delivered),
          converted: rate(report?.converted, report?.entered),
        };
        /* Why a rate is a dash, where the source did report what it is a rate of. */
        const delivered = report === undefined ? 0 : report.delivered;
        const whyNone: Partial<Record<Column, string>> =
          reports === undefined
            ? {}
            : {
                ...(delivered === 0 ? { opened: t('workflows.nothingDelivered') } : {}),
                ...((report?.entered ?? 0) === 0
                  ? { converted: t('workflows.nobodyEntered') }
                  : {}),
              };
        const failed = report?.failed ?? 0;
        const active = report?.active ?? 0;

        return (
          <li key={key}>
            <button
              type="button"
              onClick={() => onOpen(key)}
              className={cn(
                'flex h-full w-full flex-col rounded-2xl border border-transparent bg-card p-4 text-left sm:p-5',
                'ring-1 ring-edge transition-colors hover:bg-hover',
                'focus:outline-none focus-visible:ring-3 focus-visible:ring-accent-badge'
              )}
            >
              <div className="flex w-full items-center justify-between gap-3">
                <h3
                  className={cn(
                    'min-w-0 truncate font-semibold',
                    ir.meta?.name === undefined && 'text-muted italic'
                  )}
                >
                  {displayName(ir.meta?.name, t('common.untitled'))}
                </h3>
                <div className="flex shrink-0 gap-1">
                  {failed > 0 && (
                    <Badge tone="red">{t('workflows.failed', { count: failed })}</Badge>
                  )}
                  {active > 0 && (
                    <Badge tone="blue">{t('workflows.active', { count: active })}</Badge>
                  )}
                  {stateBadge?.(ir) ?? <WorkflowStateBadge state={workflowState(ir, active)} />}
                </div>
              </div>
              <p className="mt-1 truncate text-sm text-secondary">{triggerLabel(ir.trigger)}</p>
              {ir.meta?.description !== undefined && (
                <p className="mt-2 line-clamp-2 text-sm text-secondary">{ir.meta.description}</p>
              )}

              <dl className="mt-auto grid w-full grid-cols-4 gap-2 pt-4 text-sm">
                {COLUMNS.map((column) => (
                  <div key={column} className="min-w-0">
                    <dt className="truncate text-xs text-secondary">
                      {t(`workflows.columns.${column}`)}
                    </dt>
                    <dd className="mt-0.5 font-semibold tabular-nums" title={whyNone[column]}>
                      {values[column]}
                    </dd>
                    <Spark
                      values={sparkOf(report, column).slice(-SPARK_DAYS)}
                      /* A day's count or rate jumps about: a tenth more is not a swing. */
                      minSpan={0.5}
                      className="mt-2"
                    />
                  </div>
                ))}
              </dl>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

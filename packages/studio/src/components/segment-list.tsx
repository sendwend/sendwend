import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConditionIR } from 'sendwend';
import type { SegmentReport } from '../config';
import { cn } from '../utils/cn';
import { conditionText } from '../utils/condition-text';
import { Spark } from './spark';

/**
 * Segments as one card of rows, after Sendwend's console:
 * the segment, the condition that defines it, its size and a 14-day trend.
 *
 * Size is the column that matters. A segment's definition is code; what the editor cannot tell
 * you is whether the condition matches the population you meant, and that only shows up as a
 * number and its trend.
 */
export interface SegmentListItem {
  /** Wire key: how IR and the engine refer to it (`segment({ id })`). Identity, not a label. */
  id: string;
  /** Human label from `segment({ id, name })`; the list shows it, else the key. */
  label?: string;
  /** `segment({ description })`: shown as the row's tooltip. */
  description?: string;
  /** Workflows that reference it, by id. */
  usedBy: string[];
  /** The condition, when the segment is declared rather than merely referenced. */
  definition?: ConditionIR;
}

export interface SegmentListProps {
  items: SegmentListItem[];
  reports?: SegmentReport[];
  /** Open a segment's detail; the row is only clickable when this is provided. */
  onOpen?: (id: string) => void;
}

/** Bars per spark, as on the workflow cards. */
const SPARK_DAYS = 14;

const compact = (value: number) =>
  value >= 1000
    ? `${(value / 1000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}k`
    : `${value}`;

export function SegmentList({ items, reports, onOpen }: SegmentListProps) {
  const { t } = useTranslation();
  const byId = new Map((reports ?? []).map((report) => [report.id, report]));

  return (
    <div className="min-w-0 rounded-2xl border border-transparent bg-card ring-1 ring-edge">
      <div className="border-b px-4 py-3 sm:px-5">
        <h2 className="text-sm font-semibold">{t('segments.title')}</h2>
        <p className="mt-0.5 text-sm text-secondary">{t('segments.listDescription')}</p>
      </div>
      <ul className="divide-y">
        {items.map((item) => {
          const report = byId.get(item.id);
          const row = (
            <>
              {/* A phone reads it like a watchlist row; from `sm` the left wrapper turns into
                  `contents`, so name, condition and size + trend become three columns. */}
              <div className="min-w-0 flex-1 sm:contents">
                <div className="truncate text-sm font-medium">
                  {item.label !== undefined && item.label.trim() !== '' ? item.label : item.id}
                </div>
                <div className="mt-0.5 font-mono text-xs wrap-anywhere text-secondary sm:mt-0">
                  {item.definition === undefined ? (
                    <span className="font-sans text-amber-700 dark:text-amber-300">
                      {t('segments.notDefined')}
                    </span>
                  ) : (
                    <SoftBreaks text={conditionText(item.definition)} />
                  )}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="text-sm font-semibold tabular-nums sm:w-12 sm:text-right sm:font-normal">
                  {report === undefined ? '—' : compact(report.size)}
                </span>
                <Spark values={(report?.series ?? []).slice(-SPARK_DAYS)} />
              </div>
            </>
          );
          const layout =
            'flex w-full items-center gap-4 px-4 py-3 text-left sm:grid sm:grid-cols-[11rem_minmax(0,1fr)_auto] sm:px-5';
          const title =
            item.usedBy.length === 0
              ? t('segments.unused')
              : `${t('segments.usedBy')}: ${item.usedBy.join(', ')}`;
          return (
            <li key={item.id}>
              {onOpen === undefined ? (
                <div className={layout} title={item.description ?? title}>
                  {row}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpen(item.id)}
                  title={item.description ?? title}
                  className={cn(
                    layout,
                    'transition-colors hover:bg-hover focus:outline-none focus-visible:bg-hover'
                  )}
                >
                  {row}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * A condition with break opportunities after `(`, `_` and `,`, so a long one wraps at a natural
 * seam (`performed(integration_` / `connected)`) rather than mid-word.
 */
function SoftBreaks({ text }: { text: string }) {
  return text.split(/(?<=[(_,])/).map((part, index) => (
    // oxlint-disable-next-line react/no-array-index-key -- the pieces are positional
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

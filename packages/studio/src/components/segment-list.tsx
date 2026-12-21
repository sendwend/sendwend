import { useTranslation } from 'react-i18next';
import type { ConditionIR } from 'sendwend';
import type { SegmentReport } from '../config';
import { cn } from '../utils/cn';
import { displayName } from '../utils/label';
import { ConditionLine } from './condition';
import { Spark } from './spark';

/**
 * Segments on a card, as the People page lists people: a table from `md` up, a compact list on a
 * phone. Each is its name over the condition that defines it, then who uses it, its size and a
 * 14-day trend.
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
  /** `segment({ description })`: the tooltip over its name and condition. */
  description?: string;
  /** Workflows that reference it, by id. */
  usedBy: string[];
  /** The condition, when the segment is declared rather than merely referenced. */
  definition?: ConditionIR;
}

export interface SegmentListProps {
  items: SegmentListItem[];
  reports?: SegmentReport[];
  /** What to call a segment a condition names, which `items` may not hold (a search narrows them). */
  segmentName?: (id: string) => string;
  /** Open a segment's detail; the row is only clickable when this is provided. */
  onOpen?: (id: string) => void;
}

/** Days per trend, as on the workflow cards. */
const SPARK_DAYS = 14;

const compact = (value: number) =>
  value >= 1000
    ? `${(value / 1000).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}k`
    : `${value}`;

export function SegmentList({
  items,
  reports,
  segmentName = (id) => displayName(items.find((item) => item.id === id)?.label, id),
  onOpen,
}: SegmentListProps) {
  const { t } = useTranslation();
  const byId = new Map((reports ?? []).map((report) => [report.id, report]));

  const rows = items.map((item) => {
    const report = byId.get(item.id);
    return {
      item,
      open: onOpen === undefined ? undefined : () => onOpen(item.id),
      size: report === undefined ? '—' : compact(report.size),
      trend: (report?.series ?? []).slice(-SPARK_DAYS),
      identity: (
        <>
          <span className="block font-medium wrap-anywhere">
            {displayName(item.label, item.id)}
          </span>
          <span className="mt-0.5 block text-xs leading-5 text-secondary">
            {item.definition === undefined ? (
              <span className="text-amber-700 dark:text-amber-300">{t('segments.notDefined')}</span>
            ) : (
              <ConditionLine condition={item.definition} segmentName={segmentName} />
            )}
          </span>
        </>
      ),
    };
  });

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-transparent bg-card ring-1 ring-edge">
      <table className="hidden w-full text-sm md:table">
        <thead className="text-left text-xs text-secondary">
          <tr className="border-b">
            <th className="px-5 py-2 font-medium">{t('segments.columns.segment')}</th>
            <th className="px-3 py-2 font-medium whitespace-nowrap">{t('segments.usedBy')}</th>
            <th className="px-3 py-2 text-right font-medium whitespace-nowrap">
              {t('segments.size')}
            </th>
            <th className="px-5 py-2 font-medium whitespace-nowrap">
              {t('segments.columns.trend', { count: SPARK_DAYS })}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map(({ item, open, size, trend, identity }) => (
            <tr
              key={item.id}
              className={cn(open !== undefined && 'cursor-pointer hover:bg-hover')}
              onClick={open}
            >
              <td className="w-full px-5 py-2.5" title={item.description}>
                {open === undefined ? (
                  identity
                ) : (
                  /* The row opens on a click anywhere; this button is the keyboard's way in. */
                  <button
                    type="button"
                    className="block w-full min-w-0 rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30"
                    onClick={(event) => {
                      event.stopPropagation();
                      open();
                    }}
                  >
                    {identity}
                  </button>
                )}
              </td>
              <td
                className="px-3 py-2.5 whitespace-nowrap text-secondary"
                title={item.usedBy.length === 0 ? t('segments.unused') : item.usedBy.join(', ')}
              >
                {item.usedBy.length === 0
                  ? '—'
                  : t('segments.usedByCount', { count: item.usedBy.length })}
              </td>
              <td className="px-3 py-2.5 text-right font-medium tabular-nums">{size}</td>
              <td className="px-5 py-2.5">
                <Spark values={trend} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* A phone has no room for columns: the same, with the size over its trend at the right. */}
      <ul className="divide-y text-sm md:hidden">
        {rows.map(({ item, open, size, trend, identity }) => {
          const row = (
            <>
              <span className="min-w-0 flex-1">{identity}</span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-medium tabular-nums">{size}</span>
                <Spark values={trend} />
              </span>
            </>
          );
          const layout = 'flex w-full items-center gap-4 px-4 py-3 text-left';
          return (
            <li key={item.id}>
              {open === undefined ? (
                <div className={layout}>{row}</div>
              ) : (
                <button
                  type="button"
                  onClick={open}
                  className={cn(layout, 'hover:bg-hover focus:outline-none focus-visible:bg-hover')}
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

import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { superellipse } from '../../components/corner-shape';
import type { MessageStat } from '../../config';
import { cn } from '../../utils/cn';
import { number, percent } from './format';

/**
 * The shell every panel below the chart cards shares.
 *
 * A title and nothing else: the range lives in the toolbar that drives all of
 * these, and repeating it per panel only invited the two to disagree.
 */
export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6 rounded-2xl border border-border bg-card" style={superellipse}>
      <div className="border-b border-border px-5 py-3">
        <h2 className="text-sm font-semibold">{title}</h2>
      </div>
      {children}
    </section>
  );
}

/**
 * One funnel cell: the rate on top in grey, the absolute below it. The rate is
 * what you scan a column for and the count is what you check it against, so
 * neither can be the one you have to hover for.
 */
export function FunnelCell({ rate, count }: { rate: string; count: number }) {
  return (
    <td className="border-b border-border px-4 py-3 align-top tabular-nums">
      <div className="text-xs text-muted">{rate}</div>
      <div className="text-sm">{number(count)}</div>
    </td>
  );
}

/** At or past this share of the people a step reached, a skip is worth noticing. */
const SKIPPED_NOTABLE = 0.3;

/**
 * The people a step reached and sent nothing, as a share of everyone it reached; the reasons on
 * hover. A dash where it skipped no one.
 */
export function SkippedCell({ skipped }: { skipped: MessageStat['skipped'] }) {
  const { t } = useTranslation();
  if (skipped === undefined) return <NoStageCell />;
  const count = skipped.noDevice + skipped.optedOut;
  const rate = skipped.reached > 0 ? count / skipped.reached : 0;
  return (
    <td
      className="border-b border-border px-4 py-3 align-top tabular-nums"
      title={t('metrics.messages.skippedHint', {
        noDevice: number(skipped.noDevice),
        optedOut: number(skipped.optedOut),
      })}
    >
      <div
        className={cn(
          'text-xs',
          rate >= SKIPPED_NOTABLE ? 'text-amber-700 dark:text-amber-300' : 'text-muted'
        )}
      >
        {percent(rate)}
      </div>
      <div className="text-sm">{number(count)}</div>
    </td>
  );
}

/** A stage this channel does not have: a dash, not a rate of 0% that reads as a failure. */
export function NoStageCell() {
  return (
    <td className="border-b border-border px-4 py-3 align-top text-sm text-muted">
      <div className="text-xs">&nbsp;</div>—
    </td>
  );
}

import { useTranslation } from 'react-i18next';
import type { NodeIR } from 'sendwend';
import type { ConditionExplanation } from 'sendwend/testing';
import { cn } from '../../utils/cn';
import { Badge } from '../badge';
import { ConditionLine } from '../condition';
import { Select } from '../select';
import {
  type DecisionEntry,
  type OverrideValue,
  choiceLabel,
  choices,
  naturalLabel,
} from './model';

/**
 * A decision's step: the dropdown that is its result (what the data chose, or the way forced for
 * this run), and the conditions it weighed, a line each.
 */

/** Send a decision another way, on its own step: for this simulation only. */
export function DecisionSelect({
  node,
  forced,
  natural,
  onForce,
}: {
  node: NodeIR;
  forced: OverrideValue | undefined;
  /** Where their data goes, when known. */
  natural: string | undefined;
  onForce: (value: OverrideValue | undefined) => void;
}) {
  const { t } = useTranslation();
  const options = choices(node, t);
  return (
    <div className="mt-1.5 flex items-center gap-2">
      <Select
        size="xs"
        className="min-w-0 flex-1"
        aria-label={t('testRun.goOther')}
        value={forced === undefined ? '' : JSON.stringify(forced)}
        options={[
          {
            value: '',
            /* A cohort is drawn at random, not read from their data. */
            label:
              node.type === 'cohort'
                ? natural === undefined
                  ? t('testRun.asIsRandom')
                  : t('testRun.asIsRandomTo', { to: natural })
                : natural === undefined
                  ? t('testRun.asIs')
                  : t('testRun.asIsTo', { to: natural }),
          },
          ...options.map((choice) => ({
            value: JSON.stringify(choice.value),
            label: t('testRun.goTo', { to: choice.label }),
          })),
        ]}
        onChange={(value) =>
          onForce(value === '' ? undefined : (JSON.parse(value) as OverrideValue))
        }
      />
      {forced !== undefined && <Badge tone="amber">{t('testRun.forced')}</Badge>}
    </div>
  );
}

/** The conditions a decision weighed, a line each. */
export function Reason({
  node,
  entry,
  forced,
}: {
  node: NodeIR;
  entry: DecisionEntry;
  forced: boolean;
}) {
  const { t } = useTranslation();
  if (entry.explain === undefined) return null;
  /* Forced, the conditions below still show their data's way: say so, or a ✓ reads as taken. */
  const natural = forced ? naturalLabel(node, entry, t) : undefined;
  return (
    <>
      {natural !== undefined && (
        <p className="mt-1 text-secondary">{t('testRun.dataWouldTake', { to: natural })}</p>
      )}
      <Explanation node={node} explain={entry.explain} />
    </>
  );
}

/**
 * Each condition the node weighed, a line each: held or not, in words, with the value it saw.
 * An arm named after its one condition shows just that condition.
 */
function Explanation({ node, explain }: { node: NodeIR; explain: ConditionExplanation[] }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-1 flex flex-col gap-1">
      {explain.map((part, index) => (
        <li key={index} className="flex items-start gap-1.5">
          <Mark holds={part.holds} />
          <div className="min-w-0 flex-1">
            {part.kind === 'leaf' ? (
              <ExplainTree part={part} />
            ) : (
              /* Several conditions fold away, behind the case's name. */
              <details>
                <summary className="cursor-pointer wrap-anywhere text-primary hover:text-secondary">
                  {node.type === 'branch' ? choiceLabel(node, index, t) : t('testRun.details')}
                </summary>
                <div className="mt-1">
                  <ExplainTree part={part} />
                </div>
              </details>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Mark({ holds }: { holds: boolean }) {
  const { t } = useTranslation();
  return (
    <span
      aria-label={holds ? t('testRun.holds') : t('testRun.fails')}
      title={holds ? t('testRun.holds') : t('testRun.fails')}
      className={cn(
        'mt-px w-3 shrink-0 font-semibold',
        holds ? 'text-green-700 dark:text-green-400' : 'text-muted'
      )}
    >
      {holds ? '✓' : '✗'}
    </span>
  );
}

function ExplainTree({ part }: { part: ConditionExplanation }) {
  const { t } = useTranslation();
  if (part.kind === 'leaf') {
    return (
      <p className="wrap-anywhere">
        <ConditionLine condition={part.condition} className="wrap-anywhere" />
        {'actual' in part && (
          <span className="text-muted">
            {' · '}
            {t('testRun.actual', {
              value:
                part.actual === null || part.actual === undefined
                  ? t('testRun.empty')
                  : JSON.stringify(part.actual),
            })}
          </span>
        )}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {part.kind === 'segment' && (
        <p className="text-secondary">{t('testRun.inSegment', { segment: part.segment })}</p>
      )}
      {part.kind !== 'segment' && (part.kind === 'not' || part.children.length > 1) && (
        <p className="text-muted">{t(`testRun.group.${part.kind}`)}</p>
      )}
      <ul className="flex flex-col gap-1 border-l border-border pl-2">
        {part.children.map((child, index) => (
          <li key={index} className="flex items-start gap-1.5">
            <Mark holds={child.holds} />
            <div className="min-w-0 flex-1">
              <ExplainTree part={child} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

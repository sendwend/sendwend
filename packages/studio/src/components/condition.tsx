import { Link } from '@tanstack/react-router';
import { ChevronDown, type LucideIcon, Send, Shapes, Tag, UserRound, Zap } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConditionIR } from 'sendwend';
import { cn } from '../utils/cn';
import {
  type ConditionFact,
  type ConditionShape,
  conditionShape,
  durationText,
} from '../utils/condition-shape';

/*
 * A segment's condition in words. `ConditionRules`, for the segment's page, gives each fact a line
 * under how the group matches; most segments are one fact, and one needs no such heading. A group
 * inside a group is framed and folds. `ConditionLine`, for a row of a list, runs the same words
 * together, groups in parentheses.
 */

/** What to call a segment the condition names; its id when it has no name. */
type SegmentName = (id: string) => string;

const ICON: Record<ConditionFact['type'], LucideIcon> = {
  performed: Zap,
  segment: Shapes,
  reachable: Send,
  value: UserRound,
};

const groupKey = (shape: Extract<ConditionShape, { kind: 'group' }>) =>
  shape.negated ? (shape.join === 'and' ? ('notAnd' as const) : ('notOr' as const)) : shape.join;

const CJK = /[\u3400-\u9fff]/;

/**
 * What a phrase follows: words that join it to the ones before ("and", "where"), `''` right after a
 * parenthesis, or nothing at all, when it opens the line and takes a capital. Only our words do; the
 * code's names stay as the code writes them.
 */
type Opening = string | undefined;

/** A phrase of ours after its opening; no space between two Chinese ones. */
function opened(opening: Opening, text: string): string {
  if (opening === undefined) return text.charAt(0).toLocaleUpperCase() + text.slice(1);
  if (opening === '') return text;
  const gap = CJK.test(opening.slice(-1)) && CJK.test(text.charAt(0)) ? '' : ' ';
  return `${opening}${gap}${text}`;
}

function Value({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-md bg-selected px-1.5 py-0.5 text-xs font-medium wrap-anywhere text-primary">
      {children}
    </span>
  );
}

/** One fact in words, without its `where`. The code's own names stand out from the words around. */
function FactText({
  fact,
  segmentName,
  linked,
  opening,
  boldValues = false,
}: {
  fact: ConditionFact;
  segmentName: SegmentName;
  /** Segments link to their page: not inside a row that is itself a button. */
  linked: boolean;
  opening: Opening;
  /** Values as bold words rather than tinted labels. */
  boldValues?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const name = (text: string) => (
    <span className="font-medium wrap-anywhere text-primary">{text}</span>
  );
  switch (fact.type) {
    case 'performed': {
      /* No window is all of time: it goes unsaid, or turns "did not do" into "never did". */
      const verb = !fact.negated
        ? 'condition.did'
        : fact.within === undefined && fact.count === undefined
          ? 'condition.neverDid'
          : 'condition.didNot';
      /* The order is the language's: English puts the window last, Chinese first. */
      const [before = '', after = ''] = t('condition.event', {
        verb: t(verb),
        count: fact.count === undefined ? '' : t('condition.atLeast', { count: fact.count }),
        window:
          fact.within === undefined
            ? ''
            : t('condition.within', { duration: durationText(fact.within, i18n.language) }),
      })
        .split('[event]')
        .map((part) => part.replace(/\s+/g, ' ').trim());
      return (
        <>
          {opened(opening, before)} {name(fact.event)}
          {after !== '' && ` ${after}`}
        </>
      );
    }
    case 'segment':
      return (
        <>
          {opened(opening, t(fact.negated ? 'condition.notInSegment' : 'condition.inSegment'))}{' '}
          {linked ? (
            <Link
              to="/segments/$id"
              params={{ id: fact.segment }}
              className="rounded-sm font-medium wrap-anywhere text-primary underline decoration-edge-strong underline-offset-4 outline-none hover:decoration-current focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30"
            >
              {segmentName(fact.segment)}
            </Link>
          ) : (
            name(segmentName(fact.segment))
          )}
        </>
      );
    case 'reachable':
      return (
        <>
          {opened(opening, t(fact.negated ? 'condition.notReachable' : 'condition.reachable'))}{' '}
          {name(fact.channel)}
        </>
      );
    case 'value': {
      const joiner = t(fact.verb.endsWith('between') ? 'condition.range' : 'condition.or');
      return (
        <>
          {fact.of === 'trigger_payload'
            ? `${opened(opening, t('condition.trigger'))} `
            : opening !== undefined && opening !== '' && `${opening} `}
          {name(fact.path)} {t(`condition.verb.${fact.verb}`)}
          {fact.values.map((value, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- the values are positional
            <Fragment key={index}>
              {index > 0 && ` ${joiner}`} {boldValues ? name(value) : <Value>{value}</Value>}
            </Fragment>
          ))}
        </>
      );
    }
  }
}

/* ---------------------------------- Rules --------------------------------- */

/** How a group matches, said once above its facts: "Matches all of 2 conditions". */
function Matches({ group }: { group: Extract<ConditionShape, { kind: 'group' }> }) {
  const { t } = useTranslation();
  /* The word that decides it is in brackets, wherever the language puts it. */
  const [before = '', word = '', after = ''] = t(`condition.matches.${groupKey(group)}`, {
    count: group.items.length,
  }).split(/\[|\]/);
  return (
    <span className="text-sm leading-6 text-secondary">
      {before}
      <span className="rounded-md bg-selected px-1.5 py-0.5 font-medium text-primary">{word}</span>
      {after}
    </span>
  );
}

interface RulesProps {
  shape: ConditionShape;
  segmentName: SegmentName;
  /** Not inside another group: the whole condition, or an event's `where`, which is indented. */
  outermost?: boolean;
}

function Rules({ shape, segmentName, outermost = false }: RulesProps) {
  if (shape.kind === 'group') {
    const facts = (
      <ul className="mt-2 space-y-1.5">
        {shape.items.map((item, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- the facts are positional
          <li key={index}>
            <Rules shape={item} segmentName={segmentName} />
          </li>
        ))}
      </ul>
    );
    if (outermost) {
      return (
        <div>
          <Matches group={shape} />
          {facts}
        </div>
      );
    }
    return (
      <details open className="rounded-xl bg-hover px-3 py-2 ring-1 ring-edge">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-black/20 dark:focus-visible:ring-white/30 [&::-webkit-details-marker]:hidden">
          <ChevronDown
            size={16}
            strokeWidth={2}
            aria-hidden
            className="shrink-0 -rotate-90 text-muted transition-transform [[open]>summary>&]:rotate-0"
          />
          <Matches group={shape} />
        </summary>
        {facts}
      </details>
    );
  }

  const { fact } = shape;
  const Icon = fact.type === 'value' && fact.of !== 'property' ? Tag : ICON[fact.type];
  return (
    <div className="flex min-w-0 items-start gap-2.5">
      <Icon size={16} strokeWidth={2} aria-hidden className="mt-1 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-6 text-secondary">
          <FactText fact={fact} segmentName={segmentName} linked opening={undefined} boldValues />
        </p>
        {fact.type === 'performed' && fact.where !== undefined && (
          <div className="mt-1">
            <Rules shape={fact.where} segmentName={segmentName} outermost />
          </div>
        )}
      </div>
    </div>
  );
}

/** The condition with a line to each fact, under how they are matched. */
export function ConditionRules({
  condition,
  segmentName = (id) => id,
}: {
  condition: ConditionIR;
  segmentName?: SegmentName;
}) {
  return <Rules shape={conditionShape(condition)} segmentName={segmentName} outermost />;
}

/* ---------------------------------- Line ---------------------------------- */

function Line({
  shape,
  segmentName,
  opening,
  nested = false,
}: {
  shape: ConditionShape;
  segmentName: SegmentName;
  opening?: Opening;
  nested?: boolean;
}) {
  const { t } = useTranslation();
  if (shape.kind === 'fact') {
    const { fact } = shape;
    return (
      <>
        <FactText fact={fact} segmentName={segmentName} linked={false} opening={opening} />
        {/* In parentheses, so that what follows does not read as more of the event's filter. */}
        {fact.type === 'performed' && fact.where !== undefined && (
          <>
            {' ('}
            <Line shape={fact.where} segmentName={segmentName} opening={t('condition.where')} />
            {')'}
          </>
        )}
      </>
    );
  }
  const framed = nested || shape.negated;
  const before = shape.negated
    ? opened(opening, t(shape.join === 'and' ? 'condition.group.notAnd' : 'condition.group.notOr'))
    : (opening ?? '');
  return (
    <>
      {framed && (before === '' ? '(' : `${before} (`)}
      {shape.items.map((item, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- the facts are positional
        <Fragment key={index}>
          {index > 0 && ' '}
          <Line
            shape={item}
            segmentName={segmentName}
            opening={index > 0 ? t(`condition.${shape.join}`) : framed ? '' : opening}
            nested
          />
        </Fragment>
      ))}
      {framed && ')'}
    </>
  );
}

/** The condition as one run of words, groups in parentheses. */
export function ConditionLine({
  condition,
  segmentName = (id) => id,
  className,
}: {
  condition: ConditionIR;
  segmentName?: SegmentName;
  className?: string;
}) {
  return (
    <span className={cn('text-secondary', className)}>
      <Line shape={conditionShape(condition)} segmentName={segmentName} />
    </span>
  );
}

import type { ConditionIR } from 'sendwend';

/**
 * A condition as the studio words it: facts, and groups of them. Negation is folded into the words
 * ("did not do", "is not set") rather than wrapped around them.
 */
export type ConditionShape =
  | { kind: 'fact'; fact: ConditionFact }
  | { kind: 'group'; join: 'and' | 'or'; negated: boolean; items: ConditionShape[] };

type PropertyOperator = Extract<ConditionIR, { type: 'property' }>['op'];
/**
 * An operator, or one of the four orderings denied. Those have no opposite operator: `not(gt(a, 5))`
 * holds for someone without `a`, and `lte(a, 5)` does not.
 */
export type Verb = PropertyOperator | 'not_gt' | 'not_gte' | 'not_lt' | 'not_lte';

export type ConditionFact =
  | {
      type: 'performed';
      negated: boolean;
      event: string;
      count?: number;
      within?: { ms: number; value: string };
      where?: ConditionShape;
    }
  | { type: 'segment'; negated: boolean; segment: string }
  | { type: 'reachable'; negated: boolean; channel: string }
  | {
      type: 'value';
      /** Whose value: the person's, the event's (in its `where`), or the event that started a journey. */
      of: 'property' | 'payload' | 'trigger_payload';
      path: string;
      verb: Verb;
      values: string[];
    };

/** The engine defines each of these as the plain negation of its pair (condition/compile.ts). */
const OPPOSITE: Record<PropertyOperator, Verb> = {
  eq: 'ne',
  ne: 'eq',
  gt: 'not_gt',
  gte: 'not_gte',
  lt: 'not_lt',
  lte: 'not_lte',
  between: 'not_between',
  not_between: 'between',
  in_array: 'not_in_array',
  not_in_array: 'in_array',
  exists: 'not_exists',
  not_exists: 'exists',
  contains: 'not_contains',
  not_contains: 'contains',
};

/**
 * A value as its page shows it: a string bare, unless that would hide what it is. The engine compares
 * types strictly, so `"5"` is not 5 and `"false"` is not false; and an empty or padded string would
 * show as less than it is.
 */
function valueText(value: unknown): string {
  if (typeof value !== 'string') return String(value);
  const ambiguous =
    value.trim() !== value ||
    value === '' ||
    value === 'true' ||
    value === 'false' ||
    Number.isFinite(Number(value));
  return ambiguous ? JSON.stringify(value) : value;
}

export function conditionShape(c: ConditionIR, negated = false): ConditionShape {
  switch (c.type) {
    case 'not':
      return conditionShape(c.condition, !negated);
    case 'and':
    case 'or': {
      /* A group of one is that one; `and(and(a, b), c)` is one list. Neither changes the meaning. */
      const items = c.conditions
        .map((child) => conditionShape(child))
        .flatMap((item) =>
          item.kind === 'group' && item.join === c.type && !item.negated ? item.items : [item]
        );
      if (c.conditions.length === 1) return conditionShape(c.conditions[0], negated);
      return { kind: 'group', join: c.type, negated, items };
    }
    case 'performed':
      return {
        kind: 'fact',
        fact: {
          type: 'performed',
          negated,
          event: c.event,
          ...(c.count === undefined ? {} : { count: c.count }),
          ...(c.within === undefined ? {} : { within: c.within }),
          ...(c.where === undefined ? {} : { where: conditionShape(c.where) }),
        },
      };
    case 'segment':
      return { kind: 'fact', fact: { type: 'segment', negated, segment: c.segment } };
    case 'reachable':
      return { kind: 'fact', fact: { type: 'reachable', negated, channel: c.channel } };
    case 'property':
    case 'payload':
    case 'trigger_payload':
      return {
        kind: 'fact',
        fact: {
          type: 'value',
          of: c.type,
          path: c.path,
          verb: negated ? OPPOSITE[c.op] : c.op,
          values: (c.values ?? (c.value === undefined ? [] : [c.value])).map(valueText),
        },
      };
  }
}

const UNITS = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
  [1000, 'second'],
] as const;

/** `7 days`, `7 天` from 604800000 ms; the duration's own text when it is not a whole unit. */
export function durationText(duration: { ms: number; value: string }, language: string): string {
  const unit = UNITS.find(([size]) => duration.ms >= size && duration.ms % size === 0);
  if (unit === undefined) return duration.value;
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: unit[1],
    unitDisplay: 'long',
  }).format(duration.ms / unit[0]);
}

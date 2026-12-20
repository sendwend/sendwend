import { RECIPIENT_PROPERTY } from '../engine/recipient';
import type { ChannelIR, ConditionIR, PropertyOperatorIR, ScalarIR } from '../ir';

/**
 * The condition compiler: one condition becomes one SQL boolean, one SQL deadline and the set of
 * facts it reads. It is the only evaluator: there is no JavaScript twin to agree with, so the
 * semantics below are the definition, and the tests in `condition-compile.test.ts` pin each rule.
 *
 * ## Semantics
 *
 * Two-valued: every condition is TRUE or FALSE for every subject, never unknown.
 *
 * Values. A profile property (`property`) is the top-level key of the subject's props; a payload
 * field (`payload`, `trigger_payload`) is a dotted path of object keys into the event's JSON
 * (`tags.source`; a key never indexes an array). A value is *absent* when the key is missing, the JSON
 * value is `null`, or the subject has no profile at all. `userId` reads the subject's user id.
 *
 * Operators, for an actual value `a` and the condition's `v`:
 * - `exists`: `a` is present (of any JSON type, objects and arrays included); `not_exists` is its
 *   negation.
 * - `eq`: `a` and `v` have the same JSON type and are equal (numbers by value, so 5 = 5.0).
 *   Without `v`, the same as `not_exists`. `ne` is the negation of `eq`, so an absent `a` is `ne`
 *   to any `v`.
 * - `gt`, `gte`, `lt`, `lte`: both numbers, compared by value, or both strings, compared by
 *   Unicode code point (`COLLATE "C"`). Anything else, an absent `a` or a missing `v` included,
 *   is FALSE. There is no coercion: `'5' > 3` is FALSE.
 * - `between [min, max]`: `a >= min AND a <= max` by the rule above; fewer than two values is
 *   FALSE. `not_between` is its negation.
 * - `in_array`: `a eq` some value of the list; an empty list is FALSE. `not_in_array` is its
 *   negation.
 * - `contains`: `a` and `v` are both strings and `a` contains `v`. `not_contains` is its negation.
 *
 * Every negated operator is the plain negation of its positive, so `ne`, `not_between`,
 * `not_in_array` and `not_contains` hold for an absent value.
 *
 * `performed(event, where, within, count)`: at least `count` (default 1, rounded up) events of
 * that name, matching `where`, with `ts >= now - within`; the window includes both ends. A count
 * of zero or less is TRUE. `where` is a tree of `and`, `or`, `not` and `payload` over the event.
 *
 * `reachable(channel)`: no channel-wide suppression (one with no topic) and an address: a push
 * device of the subject for push, the channel's recipient property for the others, nothing
 * further for a channel without one.
 *
 * `segment(id)`: the referenced segment's condition, inlined. An unknown segment or one that
 * reaches itself is a compile error.
 *
 * `trigger_payload`: the payload of the event that started the journey, given as a parameter;
 * compiling it without one (a segment, a trigger filter) is a compile error, as is a `payload`
 * condition outside a `where`.
 *
 * ## Deadlines
 *
 * `nextCheckAt` is a time before which the condition cannot change unless a fact it reads is
 * written: the sweep revisits a subject then and not before. It may be early (a needless
 * revisit) but never late. Only a window moves on its own: a `performed` that holds stops
 * holding 1 ms after its `count`-th latest matching event leaves the window, and one that does
 * not hold cannot start to by time alone (events only leave a window). `and` and `or` take the
 * earliest of their children, `not` and `segment` the one of what they wrap; every other leaf
 * has none (SQL NULL).
 *
 * ## Injection
 *
 * Nothing from the condition is written into the statement: every name, path and value goes
 * through `bind`. The only other text is this file's own SQL, the caller's table and column
 * expressions and a count checked to be a safe integer.
 */

export interface CompileContext {
  /** The qualified tables the condition reads. */
  tables: { event: string; suppression: string; device: string };
  /** The column of the event, suppression and device tables that names the subject. */
  subjectColumn: string;
  /** The subject being tested, as an expression of the outer query. */
  subject: string;
  /** The subject's user id (`userId`), as an expression of the outer query; NULL when it has none. */
  userId: string;
  /** The subject's profile props as jsonb; NULL when there is no profile. */
  props: string;
  /** The evaluation time, a timestamptz expression (usually a parameter). */
  now: string;
  /** The journey's trigger payload as jsonb, where a `trigger_payload` condition may read it. */
  triggerPayload?: string | undefined;
  /**
   * A journey's limits on which events a `performed` counts, epoch ms: from `sinceMs` (a goal
   * counts from entry, a wait from when it began) to `untilMs` (a goal's attribution window),
   * both included, and for an event named `after.event` only those strictly later than
   * `after.ms` (the event that started the journey is not its own conversion).
   */
  bounds?: JourneyBounds | undefined;
  /** Every deployed segment, for `segment(...)` references. */
  segments: ReadonlyMap<string, ConditionIR>;
  /** Registers a parameter and returns its placeholder (`$3`). */
  bind: (value: unknown) => string;
}

export interface JourneyBounds {
  sinceMs?: number | undefined;
  untilMs?: number | undefined;
  after?: { event: string; ms: number } | undefined;
}

/** What a condition reads: a write to anything else cannot change it. */
export interface Dependencies {
  /** Profile property keys (`userId` is not one: it never changes). */
  properties: Set<string>;
  /** Event names counted by a `performed`. */
  events: Set<string>;
  /** Channels whose suppression or address a `reachable` reads. */
  channels: Set<ChannelIR>;
  /** Whether it reads the subject's push devices. */
  devices: boolean;
  /** Segments inlined into it, transitively. */
  segments: Set<string>;
  /** Whether it can change with time alone (a windowed `performed`). */
  timed: boolean;
}

export interface CompiledCondition {
  /** A boolean, never NULL. */
  predicate: string;
  /** A timestamptz, or NULL when time alone cannot change the condition. */
  nextCheckAt: string;
  dependencies: Dependencies;
}

export class ConditionCompileError extends Error {
  override name = 'ConditionCompileError';
}

export const USER_ID_PROPERTY = 'userId';

/** Compiles a condition over one subject. Throws `ConditionCompileError` on a condition it refuses. */
export function compileCondition(
  condition: ConditionIR,
  context: CompileContext
): CompiledCondition {
  refuseInvalid(condition);
  const dependencies = emptyDependencies();
  const compiled = compile(condition, context, dependencies, []);
  return { predicate: compiled.predicate, nextCheckAt: compiled.deadline, dependencies };
}

/** Compiles a `where` tree over an event payload (a jsonb expression), for a trigger's filter. */
export function compileWhere(
  where: ConditionIR,
  payload: string,
  bind: (value: unknown) => string
): string {
  refuseInvalid(where);
  return whereToSql(where, payload, bind);
}

/** The facts a condition reads, without compiling it: for the deploy-time dependency index. */
export function conditionDependencies(
  condition: ConditionIR,
  segments: ReadonlyMap<string, ConditionIR>
): Dependencies {
  const placeholder = () => '$0';
  return compileCondition(condition, {
    tables: { event: 'e', suppression: 's', device: 'd' },
    subjectColumn: 'subject',
    subject: 'subject',
    userId: 'user_id',
    props: 'props',
    now: 'now()',
    triggerPayload: 'payload',
    segments,
    bind: placeholder,
  }).dependencies;
}

function emptyDependencies(): Dependencies {
  return {
    properties: new Set(),
    events: new Set(),
    channels: new Set(),
    devices: false,
    segments: new Set(),
    timed: false,
  };
}

/**
 * What no condition may hold: NUL, which Postgres refuses in text and jsonb, and a number that is
 * not finite, which JSON cannot carry (it would read as null). The IR's schema already refuses
 * both; this is for a tree built by hand.
 */
function refuseInvalid(condition: ConditionIR): void {
  let invalid: string | undefined;
  const json = JSON.stringify(condition, (_, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value)) invalid ??= String(value);
    return value;
  });
  if (invalid !== undefined) {
    throw new ConditionCompileError(`A condition cannot hold the number ${invalid}`);
  }
  if (json.includes('\\u0000')) {
    throw new ConditionCompileError('A condition cannot hold the NUL character');
  }
}

interface Compiled {
  predicate: string;
  deadline: string;
}

const NONE = 'NULL::timestamptz';
const constant = (predicate: 'TRUE' | 'FALSE'): Compiled => ({ predicate, deadline: NONE });

function compile(
  condition: ConditionIR,
  context: CompileContext,
  dependencies: Dependencies,
  enclosing: readonly string[]
): Compiled {
  switch (condition.type) {
    case 'and':
    case 'or': {
      const children = condition.conditions.map((child) =>
        compile(child, context, dependencies, enclosing)
      );
      if (children.length === 0) return constant(condition.type === 'and' ? 'TRUE' : 'FALSE');
      const operator = condition.type === 'and' ? ' AND ' : ' OR ';
      return {
        predicate: `(${children.map((child) => child.predicate).join(operator)})`,
        deadline: earliest(children.map((child) => child.deadline)),
      };
    }
    case 'not': {
      const child = compile(condition.condition, context, dependencies, enclosing);
      return { predicate: `(NOT ${child.predicate})`, deadline: child.deadline };
    }
    case 'segment': {
      if (enclosing.includes(condition.segment)) {
        throw new ConditionCompileError(
          `Segment '${condition.segment}' refers to itself: ${[...enclosing, condition.segment].join(' -> ')}`
        );
      }
      const definition = context.segments.get(condition.segment);
      if (definition === undefined) {
        throw new ConditionCompileError(`Unknown segment '${condition.segment}'`);
      }
      dependencies.segments.add(condition.segment);
      return compile(definition, context, dependencies, [...enclosing, condition.segment]);
    }
    case 'property':
      if (condition.path === USER_ID_PROPERTY) {
        // It changes once, at sign-in: the host announces it as this property's update
        dependencies.properties.add(USER_ID_PROPERTY);
        return {
          predicate: compare(condition, () => `to_jsonb(${context.userId})`, context.bind),
          deadline: NONE,
        };
      }
      dependencies.properties.add(condition.path);
      return {
        predicate: compare(
          condition,
          () => `(${context.props} -> ${text(context.bind, condition.path)})`,
          context.bind
        ),
        deadline: NONE,
      };
    case 'trigger_payload': {
      const triggerPayload = context.triggerPayload;
      if (triggerPayload === undefined) {
        throw new ConditionCompileError(
          'A trigger payload condition is only valid in the journey its event starts'
        );
      }
      return {
        predicate: compare(
          condition,
          () => field(triggerPayload, condition.path, context.bind),
          context.bind
        ),
        deadline: NONE,
      };
    }
    case 'payload':
      throw new ConditionCompileError('A payload condition is only valid inside a where clause');
    case 'performed':
      return performed(condition, context, dependencies);
    case 'reachable':
      return { predicate: reachable(condition.channel, context, dependencies), deadline: NONE };
  }
}

/** The earliest of some deadlines: LEAST skips NULLs, so it is NULL only when all are. */
function earliest(deadlines: string[]): string {
  const some = [...new Set(deadlines.filter((deadline) => deadline !== NONE))];
  if (some.length <= 1) return some[0] ?? NONE;
  return `LEAST(${some.join(', ')})`;
}

const text = (bind: (value: unknown) => string, value: string) => `${bind(value)}::text`;
/** An epoch-ms instant as a timestamptz. Refused when not finite: it would bind as null. */
const instant = (bind: (value: unknown) => string, ms: number) => {
  if (!Number.isFinite(ms)) throw new ConditionCompileError(`Invalid instant: ${String(ms)} ms`);
  return `to_timestamp(${bind(ms)}::double precision / 1000)`;
};
const milliseconds = (bind: (value: unknown) => string, ms: number) =>
  `(${bind(ms)}::double precision * interval '1 millisecond')`;

function performed(
  condition: Extract<ConditionIR, { type: 'performed' }>,
  context: CompileContext,
  dependencies: Dependencies
): Compiled {
  const count = condition.count ?? 1;
  if (!Number.isFinite(count))
    throw new ConditionCompileError(`Invalid event count: ${String(count)}`);
  const atLeast = Math.ceil(count);
  if (!Number.isSafeInteger(atLeast)) {
    throw new ConditionCompileError(`Invalid event count: ${String(count)}`);
  }
  const within = condition.within?.ms;
  if (within !== undefined && !(Number.isFinite(within) && within >= 0)) {
    throw new ConditionCompileError(`Invalid window: ${String(within)} ms`);
  }
  dependencies.events.add(condition.event);
  if (atLeast <= 0) {
    // Holds whatever happened, but an invalid where clause is still an error. Checked with a bind
    // of its own: a parameter the statement never mentions has no type, and fails it
    if (condition.where !== undefined) whereToSql(condition.where, 'ev.payload', () => '$0');
    return constant('TRUE');
  }
  const where =
    condition.where === undefined
      ? undefined
      : whereToSql(condition.where, 'ev.payload', context.bind);
  if (within !== undefined) dependencies.timed = true;

  const window = within === undefined ? undefined : milliseconds(context.bind, within);
  let events =
    `FROM ${context.tables.event} ev ` +
    `WHERE ev.${context.subjectColumn} = ${context.subject} AND ev.name = ${text(context.bind, condition.event)}`;
  if (window !== undefined) events += ` AND ev.ts >= ${context.now} - ${window}`;
  const bounds = context.bounds;
  if (bounds?.sinceMs !== undefined)
    events += ` AND ev.ts >= ${instant(context.bind, bounds.sinceMs)}`;
  if (bounds?.untilMs !== undefined)
    events += ` AND ev.ts <= ${instant(context.bind, bounds.untilMs)}`;
  if (bounds?.after !== undefined && bounds.after.event === condition.event) {
    events += ` AND ev.ts > ${instant(context.bind, bounds.after.ms)}`;
  }
  if (where !== undefined) events += ` AND ${where}`;

  // Served by the (subject, name, ts) index, stopping at the count-th row
  const predicate =
    atLeast === 1
      ? `EXISTS (SELECT 1 ${events})`
      : `EXISTS (SELECT 1 ${events} ORDER BY ev.ts DESC OFFSET ${String(atLeast - 1)} LIMIT 1)`;
  if (window === undefined) return { predicate, deadline: NONE };
  // It holds while the count-th latest event is in the window: until 1 ms after ts + within
  const deadline =
    `((SELECT ev.ts ${events} ORDER BY ev.ts DESC OFFSET ${String(atLeast - 1)} LIMIT 1)` +
    ` + ${window} + interval '1 millisecond')`;
  return { predicate, deadline };
}

/** A where tree over the event payload `payload`. */
function whereToSql(where: ConditionIR, payload: string, bind: (value: unknown) => string): string {
  switch (where.type) {
    case 'and':
    case 'or': {
      if (where.conditions.length === 0) return where.type === 'and' ? 'TRUE' : 'FALSE';
      const operator = where.type === 'and' ? ' AND ' : ' OR ';
      return `(${where.conditions.map((child) => whereToSql(child, payload, bind)).join(operator)})`;
    }
    case 'not':
      return `(NOT ${whereToSql(where.condition, payload, bind)})`;
    case 'payload':
      return compare(where, () => field(payload, where.path, bind), bind);
    default:
      throw new ConditionCompileError(
        `A where clause tests the event payload only, not a '${where.type}' condition`
      );
  }
}

/** A dotted path of object keys into a jsonb value: `->` with a text key never indexes an array. */
function field(json: string, path: string, bind: (value: unknown) => string): string {
  return `(${path.split('.').reduce((at, key) => `${at} -> ${text(bind, key)}`, json)})`;
}

type Comparison = {
  op: PropertyOperatorIR;
  value?: ScalarIR | undefined;
  values?: ScalarIR[] | undefined;
};

/**
 * One operator over `actual`, a jsonb expression that is SQL NULL or JSON null when the value is
 * absent. Every branch is wrapped so that it yields TRUE or FALSE, never NULL.
 */
function compare(
  condition: Comparison,
  lazyActual: () => string,
  bind: (value: unknown) => string
): string {
  const actual = once(lazyActual);
  const { value, values } = condition;
  const json = (scalar: ScalarIR) => `${bind(JSON.stringify(scalar))}::text::jsonb`;
  const present = () => `COALESCE(jsonb_typeof(${actual()}) <> 'null', FALSE)`;
  const equals = (scalar: ScalarIR) => `COALESCE(${actual()} = ${json(scalar)}, FALSE)`;
  const isIn = () =>
    values === undefined || values.length === 0
      ? 'FALSE'
      : `COALESCE(${actual()} IN (${values.map(json).join(', ')}), FALSE)`;
  const isBetween = () => {
    if (values === undefined || values.length < 2) return 'FALSE';
    const [min, max] = values as [ScalarIR, ScalarIR, ...ScalarIR[]];
    return `(${order(actual, '>=', min, bind)} AND ${order(actual, '<=', max, bind)})`;
  };
  const contains = () =>
    typeof value === 'string'
      ? `COALESCE(jsonb_typeof(${actual()}) = 'string' AND strpos(${actual()} #>> '{}', ${text(bind, value)}) > 0, FALSE)`
      : 'FALSE';
  switch (condition.op) {
    case 'exists':
      return present();
    case 'not_exists':
      return `(NOT ${present()})`;
    case 'eq':
      return value === undefined ? `(NOT ${present()})` : equals(value);
    case 'ne':
      return value === undefined ? present() : `(NOT ${equals(value)})`;
    case 'gt':
      return order(actual, '>', value, bind);
    case 'gte':
      return order(actual, '>=', value, bind);
    case 'lt':
      return order(actual, '<', value, bind);
    case 'lte':
      return order(actual, '<=', value, bind);
    case 'between':
      return isBetween();
    case 'not_between':
      return `(NOT ${isBetween()})`;
    case 'in_array':
      return isIn();
    case 'not_in_array':
      return `(NOT ${isIn()})`;
    case 'contains':
      return contains();
    case 'not_contains':
      return `(NOT ${contains()})`;
  }
}

/** An ordering of two numbers or two strings; anything else is FALSE. */
function order(
  actual: () => string,
  operator: '>' | '>=' | '<' | '<=',
  value: ScalarIR | undefined,
  bind: (value: unknown) => string
): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'FALSE';
    return (
      `COALESCE(CASE WHEN jsonb_typeof(${actual()}) = 'number' ` +
      `THEN (${actual()})::numeric ${operator} ${text(bind, String(value))}::numeric END, FALSE)`
    );
  }
  if (typeof value === 'string') {
    return (
      `COALESCE(CASE WHEN jsonb_typeof(${actual()}) = 'string' ` +
      `THEN (${actual()} #>> '{}') COLLATE "C" ${operator} ${text(bind, value)} COLLATE "C" END, FALSE)`
    );
  }
  return 'FALSE';
}

/** Asked for only by a branch that uses it: a parameter no statement mentions has no type. */
function once(make: () => string): () => string {
  let made: string | undefined;
  return () => (made ??= make());
}

function reachable(
  channel: ChannelIR,
  context: CompileContext,
  dependencies: Dependencies
): string {
  dependencies.channels.add(channel);
  const subject = `${context.subjectColumn} = ${context.subject}`;
  // The channel-wide opt-out only: its row has no topic
  const suppressed =
    `EXISTS (SELECT 1 FROM ${context.tables.suppression} s ` +
    `WHERE s.${subject} AND s.channel = ${text(context.bind, channel)} AND s.topic IS NULL)`;
  let address: string;
  if (channel === 'push') {
    dependencies.devices = true;
    address = `EXISTS (SELECT 1 FROM ${context.tables.device} d WHERE d.${subject})`;
  } else {
    const path = RECIPIENT_PROPERTY[channel];
    if (path === undefined) {
      address = 'TRUE';
    } else {
      dependencies.properties.add(path);
      address = `COALESCE(jsonb_typeof(${context.props} -> ${text(context.bind, path)}) <> 'null', FALSE)`;
    }
  }
  return `(NOT ${suppressed} AND ${address})`;
}

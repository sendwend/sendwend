import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type CompileContext,
  ConditionCompileError,
  compileCondition,
  compileWhere,
  conditionDependencies,
} from '../src/condition/compile';
import { RECIPIENT_PROPERTY } from '../src/engine/recipient';
import type { ChannelIR, ConditionIR, PropertyOperatorIR, ScalarIR } from '../src/ir';

/**
 * The compiler is the only evaluator, so its semantics are pinned two ways: an executable model of
 * the spec in `compile.ts` (`model` below, plain TypeScript over the same world) must agree with
 * the SQL on every subject for a few thousand generated conditions, and the rules most likely to
 * be got wrong have a test of their own.
 */

const NOW = Date.UTC(2026, 0, 31);
const DAY = 24 * 60 * 60 * 1000;
const days = (n: number) => ({ value: `${String(n)} days`, ms: n * DAY });

/* --------------------------------- The world -------------------------------- */

interface Subject {
  id: string;
  userId: string | null;
  props: Record<string, unknown> | null;
  events: { name: string; ts: number; payload: unknown }[];
  suppressed: { channel: ChannelIR; topic: string | null }[];
  devices: number;
}

const SUBJECTS: Subject[] = [
  {
    id: 's-number',
    userId: 'u1',
    props: { score: 5, plan: 'pro', email: 'a@example.com', flag: true },
    events: [
      {
        name: 'login',
        ts: NOW - 2 * DAY,
        payload: { plan: 'pro', amount: 10, tags: { source: 'ad' } },
      },
      { name: 'login', ts: NOW - 20 * DAY, payload: { plan: 'free', amount: 3 } },
      { name: 'login', ts: NOW - 40 * DAY, payload: { plan: 'pro', amount: 30 } },
    ],
    suppressed: [{ channel: 'email', topic: null }],
    devices: 1,
  },
  {
    id: 's-zero',
    userId: 'u2',
    props: { score: 0, plan: 'free', flag: false, phone: '+1' },
    events: [
      { name: 'login', ts: NOW - 7 * DAY, payload: { amount: '10', list: [1, 2], tags: null } },
      { name: 'buy', ts: NOW, payload: { amount: 0, nested: { deep: { x: 1 } } } },
    ],
    suppressed: [
      { channel: 'push', topic: null },
      { channel: 'sms', topic: 'promo' },
    ],
    devices: 2,
  },
  {
    id: 's-decimal',
    userId: 'u3',
    props: { score: 5.0, plan: 'PRO', email: null },
    events: [{ name: 'login', ts: NOW + DAY, payload: {} }],
    suppressed: [],
    devices: 0,
  },
  {
    id: 's-numeric-string',
    userId: 'u4',
    props: { score: '5', plan: 'pro plan' },
    events: [],
    suppressed: [],
    devices: 0,
  },
  {
    id: 's-text',
    userId: '5',
    props: { score: 'abc', plan: '' },
    events: [],
    suppressed: [],
    devices: 0,
  },
  {
    id: 's-bool',
    userId: 'u6',
    props: { score: true, plan: 'é' },
    events: [],
    suppressed: [],
    devices: 0,
  },
  {
    id: 's-nested',
    userId: 'u7',
    props: { score: { value: 5 }, plan: ['pro'], email: { to: 'x' } },
    events: [],
    suppressed: [],
    devices: 0,
  },
  {
    id: 's-null',
    userId: 'u8',
    props: { score: null, plan: null, email: null },
    events: [],
    suppressed: [],
    devices: 0,
  },
  // Code point order and UTF-16 order part between an astral character and U+E000 to U+FFFF
  {
    id: 's-astral',
    userId: 'u9',
    props: { plan: '\u{1F600}', email: 'a\u{1F600}' },
    events: [],
    suppressed: [],
    devices: 0,
  },
  {
    id: 's-bmp-high',
    userId: 'u10',
    props: { plan: '\uFF21', email: 'a\uFF21' },
    events: [],
    suppressed: [],
    devices: 0,
  },
  { id: 's-empty', userId: 'u11', props: {}, events: [], suppressed: [], devices: 0 },
  {
    id: 's-anonymous',
    userId: null,
    props: null,
    events: [
      { name: 'login', ts: NOW - DAY, payload: { list: [] } },
      { name: 'buy', ts: NOW - DAY, payload: { amount: 100, tags: { source: 'mail' } } },
      { name: 'buy', ts: NOW - 2 * DAY, payload: { amount: 200 } },
      // Exactly on the 7-day edge: in the window, and out of it 1 ms later
      { name: 'buy', ts: NOW - 7 * DAY, payload: { amount: 1 } },
    ],
    suppressed: [],
    devices: 1,
  },
];

const SEGMENTS = new Map<string, ConditionIR>([
  ['pro', { type: 'property', path: 'plan', op: 'eq', value: 'pro' }],
  [
    'pro_or_active',
    {
      type: 'or',
      conditions: [
        { type: 'segment', segment: 'pro' },
        { type: 'performed', event: 'login', within: days(7) },
      ],
    },
  ],
  ['loop_a', { type: 'segment', segment: 'loop_b' }],
  ['loop_b', { type: 'segment', segment: 'loop_a' }],
]);

let pg: PGlite;

beforeAll(async () => {
  pg = await PGlite.create();
  await pg.exec(`
    CREATE TABLE subject (id text PRIMARY KEY, subject_id text, props jsonb);
    CREATE TABLE event (subject text, name text, ts timestamptz, payload jsonb);
    CREATE INDEX ON event (subject, name, ts);
    CREATE TABLE suppression (subject text, channel text, topic text);
    CREATE TABLE device (subject text, token text);
  `);
  for (const subject of SUBJECTS) {
    await pg.query(`INSERT INTO subject VALUES ($1, $2, $3::text::jsonb)`, [
      subject.id,
      subject.userId,
      subject.props === null ? null : JSON.stringify(subject.props),
    ]);
    for (const event of subject.events) {
      await pg.query(
        `INSERT INTO event VALUES ($1, $2, to_timestamp($3::double precision / 1000), $4::text::jsonb)`,
        [subject.id, event.name, event.ts, JSON.stringify(event.payload)]
      );
    }
    for (const { channel, topic } of subject.suppressed) {
      await pg.query(`INSERT INTO suppression VALUES ($1, $2, $3)`, [subject.id, channel, topic]);
    }
    for (let i = 0; i < subject.devices; i++) {
      await pg.query(`INSERT INTO device VALUES ($1, $2)`, [subject.id, `t${String(i)}`]);
    }
  }
}, 30_000);
afterAll(async () => {
  await pg.close();
});

/* ----------------------------- Running the SQL ----------------------------- */

interface Verdict {
  holds: boolean | null;
  /** Epoch ms, or null. */
  deadline: number | null;
}

function context(params: unknown[], options: { triggerPayload?: boolean } = {}): CompileContext {
  return {
    tables: { event: 'event', suppression: 'suppression', device: 'device' },
    subjectColumn: 'subject',
    subject: 'su.id',
    userId: 'su.subject_id',
    props: 'su.props',
    now: 'to_timestamp($1::double precision / 1000)',
    triggerPayload: options.triggerPayload === true ? 'tp.payload' : undefined,
    segments: SEGMENTS,
    bind(value) {
      params.push(value);
      return `$${String(params.length)}`;
    },
  };
}

/** Each condition's verdict per subject, many conditions to a statement. */
async function verdicts(conditions: ConditionIR[], now = NOW): Promise<Map<string, Verdict>[]> {
  const out: Map<string, Verdict>[] = [];
  for (let start = 0; start < conditions.length; start += 40) {
    const chunk = conditions.slice(start, start + 40);
    const params: unknown[] = [now];
    const columns = chunk.map((condition, i) => {
      const compiled = compileCondition(condition, context(params));
      return `${compiled.predicate} AS h${String(i)}, extract(epoch FROM ${compiled.nextCheckAt}) * 1000 AS d${String(i)}`;
    });
    const statement = `SELECT su.id, $1::double precision AS now, ${columns.join(', ')} FROM subject su ORDER BY su.id`;
    const result = await pg.query<Record<string, unknown>>(statement, params);
    chunk.forEach((_, i) => {
      const map = new Map<string, Verdict>();
      for (const row of result.rows) {
        const deadline = row[`d${String(i)}`];
        map.set(row.id as string, {
          holds: row[`h${String(i)}`] as boolean | null,
          deadline: deadline === null ? null : Math.round(Number(deadline)),
        });
      }
      out.push(map);
    });
  }
  return out;
}

async function holders(condition: ConditionIR, now = NOW): Promise<string[]> {
  const map = (await verdicts([condition], now))[0] ?? new Map<string, Verdict>();
  return [...map].filter(([, v]) => v.holds === true).map(([id]) => id);
}

/* ------------------------------ The spec, in JS ----------------------------- */

const absent = (value: unknown) => value === undefined || value === null;

function typeOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function same(a: unknown, b: ScalarIR): boolean {
  return !absent(a) && typeOf(a) === typeOf(b) && a === b;
}

function ordered(a: unknown, op: '>' | '>=' | '<' | '<=', b: ScalarIR | undefined): boolean {
  if (b === undefined || absent(a)) return false;
  let c: number;
  if (typeof b === 'number' && typeof a === 'number' && Number.isFinite(b)) c = a - b;
  else if (typeof b === 'string' && typeof a === 'string') c = codePointCompare(a, b);
  else return false;
  return op === '>' ? c > 0 : op === '>=' ? c >= 0 : op === '<' ? c < 0 : c <= 0;
}

function codePointCompare(a: string, b: string): number {
  const points = (text: string) => {
    const out: number[] = [];
    for (const ch of text) out.push(ch.codePointAt(0) ?? 0);
    return out;
  };
  const x = points(a);
  const y = points(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  }
  return x.length - y.length;
}

function op(
  actual: unknown,
  condition: { op: PropertyOperatorIR; value?: ScalarIR; values?: ScalarIR[] }
): boolean {
  const { value, values } = condition;
  const isIn = () => (values ?? []).some((v) => same(actual, v));
  const isBetween = () =>
    values !== undefined &&
    values.length >= 2 &&
    ordered(actual, '>=', values[0]) &&
    ordered(actual, '<=', values[1]);
  const contains = () =>
    typeof value === 'string' && typeof actual === 'string' && actual.includes(value);
  switch (condition.op) {
    case 'exists':
      return !absent(actual);
    case 'not_exists':
      return absent(actual);
    case 'eq':
      return value === undefined ? absent(actual) : same(actual, value);
    case 'ne':
      return value === undefined ? !absent(actual) : !same(actual, value);
    case 'gt':
      return ordered(actual, '>', value);
    case 'gte':
      return ordered(actual, '>=', value);
    case 'lt':
      return ordered(actual, '<', value);
    case 'lte':
      return ordered(actual, '<=', value);
    case 'between':
      return isBetween();
    case 'not_between':
      return !isBetween();
    case 'in_array':
      return isIn();
    case 'not_in_array':
      return !isIn();
    case 'contains':
      return contains();
    case 'not_contains':
      return !contains();
  }
}

function at(json: unknown, path: string): unknown {
  let current = json;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function matchesWhere(where: ConditionIR, payload: unknown): boolean {
  switch (where.type) {
    case 'and':
      return where.conditions.every((c) => matchesWhere(c, payload));
    case 'or':
      return where.conditions.some((c) => matchesWhere(c, payload));
    case 'not':
      return !matchesWhere(where.condition, payload);
    case 'payload':
      return op(at(payload, where.path), where);
    default:
      throw new Error('not a where');
  }
}

/** The spec's verdict and its earliest deadline (the model is exact; the SQL may only be earlier). */
function model(condition: ConditionIR, subject: Subject, now = NOW): Verdict {
  switch (condition.type) {
    case 'and':
    case 'or': {
      const children = condition.conditions.map((c) => model(c, subject, now));
      const holds =
        condition.type === 'and'
          ? children.every((c) => c.holds === true)
          : children.some((c) => c.holds === true);
      const deadlines = children.flatMap((c) => (c.deadline === null ? [] : [c.deadline]));
      return { holds, deadline: deadlines.length === 0 ? null : Math.min(...deadlines) };
    }
    case 'not': {
      const child = model(condition.condition, subject, now);
      return { holds: child.holds !== true, deadline: child.deadline };
    }
    case 'segment':
      return model(SEGMENTS.get(condition.segment) as ConditionIR, subject, now);
    case 'property': {
      const actual =
        condition.path === 'userId'
          ? (subject.userId ?? undefined)
          : subject.props !== null && Object.hasOwn(subject.props, condition.path)
            ? subject.props[condition.path]
            : undefined;
      return { holds: op(actual, condition), deadline: null };
    }
    case 'performed': {
      const atLeast = Math.ceil(condition.count ?? 1);
      if (atLeast <= 0) return { holds: true, deadline: null };
      const since = condition.within === undefined ? -Infinity : now - condition.within.ms;
      const matching = subject.events
        .filter(
          (e) =>
            e.name === condition.event &&
            e.ts >= since &&
            (condition.where === undefined || matchesWhere(condition.where, e.payload))
        )
        .map((e) => e.ts)
        .sort((a, b) => b - a);
      const holds = matching.length >= atLeast;
      return {
        holds,
        deadline:
          condition.within === undefined || !holds
            ? null
            : (matching[atLeast - 1] ?? 0) + condition.within.ms + 1,
      };
    }
    case 'reachable': {
      const suppressed = subject.suppressed.some(
        (s) => s.channel === condition.channel && s.topic === null
      );
      let address: boolean;
      if (condition.channel === 'push') address = subject.devices > 0;
      else {
        const path = RECIPIENT_PROPERTY[condition.channel];
        address = path === undefined || !absent(subject.props?.[path]);
      }
      return { holds: !suppressed && address, deadline: null };
    }
    default:
      throw new Error(`model: ${condition.type}`);
  }
}

/* ------------------------------- The generator ------------------------------ */

const VALUES: (ScalarIR | undefined)[] = [
  undefined,
  5,
  0,
  4.9,
  '5',
  'pro',
  'PRO',
  'pr',
  '',
  'é',
  '\u{1F600}',
  '\uFF21',
  'a',
  true,
  false,
];
const OPS: PropertyOperatorIR[] = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'not_between',
  'in_array',
  'not_in_array',
  'exists',
  'not_exists',
  'contains',
  'not_contains',
];
const RANGES: ScalarIR[][] = [
  [],
  [0],
  [0, 5],
  [5, 0],
  ['a', 'q'],
  ['p', 'pro'],
  [0, 'z'],
  [true, false],
];

function comparisons(): { op: PropertyOperatorIR; value?: ScalarIR; values?: ScalarIR[] }[] {
  const out: { op: PropertyOperatorIR; value?: ScalarIR; values?: ScalarIR[] }[] = [];
  for (const operator of OPS) {
    if (operator === 'exists' || operator === 'not_exists') out.push({ op: operator });
    else if (operator.endsWith('between') || operator.endsWith('in_array')) {
      for (const values of RANGES) out.push({ op: operator, values });
    } else {
      for (const value of VALUES)
        out.push(value === undefined ? { op: operator } : { op: operator, value });
    }
  }
  return out;
}

const PROPERTY_PATHS = ['score', 'plan', 'email', 'flag', 'missing', 'userId'];
const PAYLOAD_PATHS = ['amount', 'plan', 'tags.source', 'tags', 'list', 'nested.deep.x', 'missing'];

function propertyConditions(): ConditionIR[] {
  return PROPERTY_PATHS.flatMap((path) =>
    comparisons().map((c): ConditionIR => ({
      type: 'property',
      path,
      op: c.op,
      value: c.value,
      values: c.values,
    }))
  );
}

function performedConditions(): ConditionIR[] {
  const out: ConditionIR[] = [];
  const wheres: (ConditionIR | undefined)[] = [
    undefined,
    ...PAYLOAD_PATHS.flatMap((path) =>
      comparisons()
        .filter((_, i) => i % 7 === 0)
        .map((c): ConditionIR => ({
          type: 'payload',
          path,
          op: c.op,
          value: c.value,
          values: c.values,
        }))
    ),
  ];
  let k = 0;
  for (const event of ['login', 'buy', 'never']) {
    for (const within of [undefined, days(1), days(7), days(30)]) {
      for (const count of [undefined, 0, 1, 1.5, 2, 3]) {
        out.push({ type: 'performed', event, within, count });
        // A few of the where clauses each, so that every one is met somewhere
        for (let n = 0; n < 4; n++) {
          const where = wheres[1 + (k++ % (wheres.length - 1))];
          out.push({ type: 'performed', event, within, count, where });
        }
      }
    }
  }
  return out;
}

const REACHABLE: ConditionIR[] = (
  ['email', 'sms', 'push', 'in_app', 'slack', 'discord', 'survey'] as ChannelIR[]
).map((channel) => ({ type: 'reachable', channel }));

/** Deterministic: the same trees every run. */
function combinations(leaves: ConditionIR[]): ConditionIR[] {
  let seed = 7;
  const pick = () => {
    seed = (seed * 48271) % 2147483647;
    return leaves[seed % leaves.length] ?? { type: 'and', conditions: [] };
  };
  const out: ConditionIR[] = [
    { type: 'and', conditions: [] },
    { type: 'or', conditions: [] },
    { type: 'segment', segment: 'pro' },
    { type: 'segment', segment: 'pro_or_active' },
    { type: 'not', condition: { type: 'segment', segment: 'pro_or_active' } },
  ];
  for (let i = 0; i < 300; i++) {
    const a = pick();
    const b = pick();
    const c = pick();
    out.push(
      { type: 'and', conditions: [a, b] },
      { type: 'or', conditions: [a, { type: 'not', condition: b }] },
      {
        type: 'not',
        condition: { type: 'and', conditions: [a, { type: 'or', conditions: [b, c] }] },
      }
    );
  }
  return out;
}

/* ---------------------------------- Tests ---------------------------------- */

describe('agrees with the spec on every subject', () => {
  const leaves = [...propertyConditions(), ...performedConditions(), ...REACHABLE];
  const cases: [string, ConditionIR[]][] = [
    ['property', propertyConditions()],
    ['performed', performedConditions()],
    ['reachable', REACHABLE],
    ['combinations', combinations(leaves)],
  ];

  test.each(cases)('%s', async (_, conditions) => {
    const all = await verdicts(conditions);
    const mismatches: string[] = [];
    conditions.forEach((condition, i) => {
      for (const subject of SUBJECTS) {
        const sql = all[i]?.get(subject.id) ?? { holds: null, deadline: null };
        const expected = model(condition, subject);
        // Never NULL, always the spec's answer
        if (sql.holds !== expected.holds) {
          mismatches.push(
            `${subject.id} ${JSON.stringify(condition)}: sql ${String(sql.holds)}, spec ${String(expected.holds)}`
          );
        }
        // The spec allows an early deadline, never a late one; this compiler gives the exact one
        if (sql.deadline !== expected.deadline) {
          mismatches.push(
            `${subject.id} ${JSON.stringify(condition)}: deadline ${String(sql.deadline)}, spec ${String(expected.deadline)}`
          );
        }
      }
    });
    expect(mismatches.slice(0, 10)).toEqual([]);
    expect(conditions.length).toBeGreaterThan(5);
  });
});

describe('values', () => {
  test('no coercion across types', async () => {
    expect(await holders({ type: 'property', path: 'score', op: 'gt', value: 3 })).toEqual([
      's-decimal',
      's-number',
    ]);
    expect(await holders({ type: 'property', path: 'score', op: 'eq', value: '5' })).toEqual([
      's-numeric-string',
    ]);
    expect(await holders({ type: 'property', path: 'userId', op: 'eq', value: 5 })).toEqual([]);
  });

  test('numbers compare by value', async () => {
    expect(await holders({ type: 'property', path: 'score', op: 'eq', value: 5 })).toEqual([
      's-decimal',
      's-number',
    ]);
  });

  test('strings compare by code point, not by UTF-16 unit', async () => {
    // In UTF-16 U+1F600 (a surrogate pair, 0xD83D…) sorts below U+FF21; by code point above it
    expect(await holders({ type: 'property', path: 'plan', op: 'gt', value: '\uFF21' })).toEqual([
      's-astral',
    ]);
  });

  test('JSON null, a missing key and a missing profile are all absent', async () => {
    const missing = await holders({ type: 'property', path: 'email', op: 'not_exists' });
    expect(missing).toEqual(
      expect.arrayContaining(['s-null', 's-empty', 's-anonymous', 's-decimal'])
    );
    expect(await holders({ type: 'property', path: 'email', op: 'ne', value: 'x' })).toEqual(
      expect.arrayContaining(['s-null', 's-anonymous'])
    );
  });

  test('exists sees objects and arrays', async () => {
    expect(await holders({ type: 'property', path: 'email', op: 'exists' })).toEqual(
      expect.arrayContaining(['s-nested'])
    );
  });

  test('a key on the prototype is just a key', async () => {
    expect(await holders({ type: 'property', path: 'toString', op: 'exists' })).toEqual([]);
  });
});

describe('performed', () => {
  test('the window includes its edge, and leaves it 1 ms later', async () => {
    const condition: ConditionIR = {
      type: 'performed',
      event: 'buy',
      within: days(7),
      count: 3,
    };
    expect(await holders(condition)).toEqual(['s-anonymous']);
    expect(await holders(condition, NOW + 1)).toEqual([]);
    const [map] = await verdicts([condition]);
    // The third latest buy is the one on the edge
    expect(map.get('s-anonymous')?.deadline).toBe(NOW + 1);
  });

  test('the deadline is the count-th latest matching event plus the window plus 1 ms', async () => {
    const condition: ConditionIR = {
      type: 'performed',
      event: 'login',
      within: days(30),
      count: 2,
    };
    const [map] = await verdicts([condition]);
    expect(map.get('s-number')).toEqual({ holds: true, deadline: NOW - 20 * DAY + 30 * DAY + 1 });
    // Not holding: time alone cannot make it hold
    expect(map.get('s-zero')).toEqual({ holds: false, deadline: null });
  });

  test('re-checked at its deadline, the condition has changed', async () => {
    const condition: ConditionIR = {
      type: 'performed',
      event: 'login',
      within: days(30),
      count: 2,
    };
    const [map] = await verdicts([condition]);
    const deadline = map.get('s-number')?.deadline as number;
    expect(await holders(condition, deadline - 1)).toContain('s-number');
    expect(await holders(condition, deadline)).not.toContain('s-number');
  });

  test('and / or take the earliest deadline, not the one of what decides', async () => {
    const soon: ConditionIR = { type: 'performed', event: 'login', within: days(7) };
    const later: ConditionIR = { type: 'performed', event: 'login', within: days(30) };
    const [both] = await verdicts([
      { type: 'and', conditions: [later, { type: 'not', condition: soon }] },
    ]);
    expect(both.get('s-number')?.deadline).toBe(NOW - 2 * DAY + 7 * DAY + 1);
  });

  test('a fractional count rounds up and a count of zero always holds', async () => {
    expect(await holders({ type: 'performed', event: 'login', count: 2.5 })).toEqual(['s-number']);
    expect(await holders({ type: 'performed', event: 'never', count: 0 })).toHaveLength(
      SUBJECTS.length
    );
  });

  test('a where reads nested payload fields, never through an array', async () => {
    expect(
      await holders({
        type: 'performed',
        event: 'buy',
        where: { type: 'payload', path: 'nested.deep.x', op: 'eq', value: 1 },
      })
    ).toEqual(['s-zero']);
    expect(
      await holders({
        type: 'performed',
        event: 'login',
        where: { type: 'payload', path: 'list.0', op: 'exists' },
      })
    ).toEqual([]);
  });
});

describe('compile errors', () => {
  const compile = (condition: ConditionIR, triggerPayload = false) =>
    compileCondition(condition, context([NOW], { triggerPayload }));

  test.each<[string, ConditionIR]>([
    ['unknown segment', { type: 'segment', segment: 'nope' }],
    ['a segment cycle', { type: 'segment', segment: 'loop_a' }],
    ['payload outside where', { type: 'payload', path: 'x', op: 'exists' }],
    [
      'a non-payload condition in a where',
      {
        type: 'performed',
        event: 'buy',
        where: { type: 'property', path: 'plan', op: 'exists' },
      },
    ],
    [
      'trigger payload without a journey',
      { type: 'trigger_payload', event: 'e', path: 'x', op: 'exists' },
    ],
    ['NUL', { type: 'property', path: 'plan', op: 'eq', value: 'a\u0000b' }],
    ['NaN', { type: 'property', path: 'score', op: 'eq', value: Number.NaN }],
    ['an infinite count', { type: 'performed', event: 'buy', count: Number.POSITIVE_INFINITY }],
    ['a negative window', { type: 'performed', event: 'buy', within: { value: '-1', ms: -1 } }],
  ])('%s', (_, condition) => {
    expect(() => compile(condition)).toThrow(ConditionCompileError);
  });

  test('the error names the cycle', () => {
    expect(() => compile({ type: 'segment', segment: 'loop_a' })).toThrow(
      'loop_a -> loop_b -> loop_a'
    );
  });
});

describe('trigger payload', () => {
  test('reads the parameter it is given', async () => {
    const params: unknown[] = [NOW, JSON.stringify({ order: { total: 42 } })];
    const compiled = compileCondition(
      { type: 'trigger_payload', event: 'buy', path: 'order.total', op: 'gte', value: 40 },
      { ...context(params, { triggerPayload: true }), triggerPayload: '$2::text::jsonb' }
    );
    const { rows } = await pg.query<{ holds: boolean }>(
      `SELECT $1::double precision AS now, ${compiled.predicate} AS holds FROM subject su WHERE su.id = 's-empty'`,
      params
    );
    expect(rows[0]?.holds).toBe(true);
  });

  test('compileWhere tests a payload', async () => {
    const params: unknown[] = [JSON.stringify({ tags: { source: 'ad' } })];
    const bind = (value: unknown) => {
      params.push(value);
      return `$${String(params.length)}`;
    };
    const sql = compileWhere(
      { type: 'payload', path: 'tags.source', op: 'in_array', values: ['ad', 'mail'] },
      '$1::text::jsonb',
      bind
    );
    const { rows } = await pg.query<{ holds: boolean }>(`SELECT ${sql} AS holds`, params);
    expect(rows[0]?.holds).toBe(true);
  });
});

describe('dependencies', () => {
  test('collects what the condition reads, through segments', () => {
    const deps = conditionDependencies(
      {
        type: 'and',
        conditions: [
          { type: 'segment', segment: 'pro_or_active' },
          { type: 'reachable', channel: 'email' },
          { type: 'reachable', channel: 'push' },
          { type: 'property', path: 'userId', op: 'exists' },
          { type: 'performed', event: 'buy', count: 0 },
        ],
      },
      SEGMENTS
    );
    expect(deps).toEqual({
      properties: new Set(['plan', 'email', 'userId']),
      events: new Set(['login', 'buy']),
      channels: new Set(['email', 'push']),
      devices: true,
      segments: new Set(['pro_or_active', 'pro']),
      timed: true,
    });
  });

  test('a condition without a window is not timed', () => {
    expect(
      conditionDependencies({ type: 'performed', event: 'buy', count: 2 }, SEGMENTS).timed
    ).toBe(false);
  });
});

describe('injection', () => {
  test('no name, path or value reaches the statement text', () => {
    const evil = "x'); DROP TABLE subject; --";
    const params: unknown[] = [NOW];
    const compiled = compileCondition(
      {
        type: 'and',
        conditions: [
          { type: 'property', path: evil, op: 'eq', value: evil },
          {
            type: 'performed',
            event: evil,
            where: { type: 'payload', path: `${evil}.${evil}`, op: 'contains', value: evil },
          },
        ],
      },
      context(params)
    );
    expect(compiled.predicate).not.toContain('DROP');
    expect(
      params.filter((p) => typeof p === 'string' && p.includes('DROP')).length
    ).toBeGreaterThan(3);
  });
});

test('the generated conditions split the subjects, so agreement means something', async () => {
  const conditions = [...propertyConditions(), ...performedConditions()];
  const all = await verdicts(conditions);
  const split = all.filter((map) => {
    const held = [...map.values()].filter((v) => v.holds).length;
    return held > 0 && held < SUBJECTS.length;
  });
  expect(conditions.length).toBeGreaterThan(1200);
  expect(split.length / conditions.length).toBeGreaterThan(0.2);
});

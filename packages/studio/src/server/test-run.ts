import { type ChannelIR, type ScalarIR, isConfig } from 'sendwend';
import {
  type SimulatorEventInput,
  type SimulatorOverride,
  type SimulatorScenario,
  type SimulatorTraceEntry,
  createSimulator,
} from 'sendwend/testing';
import type { DeviceOwner, Person, StatsSource, TimelineItem } from '../config';
import { TestSendError } from './test-send-request';

/**
 * Test run: one workflow walked end to end for one person, on the dev server, in memory. It is
 * `sendwend/testing`'s simulator — the IR the Worker deploys, the interpreter it runs, the
 * contract and template props checked as they are there — on a virtual clock, so a week of
 * delays takes milliseconds. Nothing is written: no instance, no message row, no event. Custom
 * actions are recorded, not run, and messages are collected for the page to preview; sending one
 * is the template test send's job, with the props the run resolved.
 *
 * The person is either a real one, read from the stats source (profile, opt-outs, push devices,
 * recent events) as a starting point, or the profile the page sends. Either way the profile the
 * page sends wins, so a field can be changed to try another branch.
 */

const CHANNELS = new Set<string>(['email', 'sms', 'push', 'in_app', 'slack', 'discord', 'survey']);

export interface TestRunRequest {
  workflow: string;
  /** An email address or user id to start from; absent for a made-up person. */
  who?: string;
  /** Profile fields, over the person's own. */
  profile?: Record<string, unknown>;
  /** The trigger event's payload, for an event-triggered workflow. */
  payload?: Record<string, unknown>;
  /** ISO timestamp the person enters at; now when absent. */
  startAt?: string;
  /** Decisions to force, by node id (see `SimulatorScenario.overrides`). */
  overrides?: Record<string, SimulatorOverride>;
}

/** The person the run started from, as the page shows it. */
export interface TestRunPerson {
  /** The user id the run used. */
  id: string;
  /** Found in the stats source; false for a made-up person or an unknown address. */
  found: boolean;
  email?: string;
  /** The profile the run started with: the person's, with the page's fields over it. */
  profile: Record<string, ScalarIR>;
  /** Their opt-outs, as `coalesce(topic, channel)`. */
  optedOut: string[];
  devices: number;
  /** Events of theirs the run counts as history (`performed` conditions read them). */
  events: number;
  /** Stored profile fields the contract refuses, left out of the run. */
  dropped?: string[];
}

export type TestRunResult =
  | {
      ok: true;
      person: TestRunPerson;
      /** The trigger payload the run entered with. */
      payload: Record<string, unknown>;
      startAt: number;
      finalNow: number;
      outcome: { status: string; reason?: string; convertedAt?: number };
      trace: SimulatorTraceEntry[];
    }
  | {
      ok: false;
      person: TestRunPerson;
      payload: Record<string, unknown>;
      startAt: number;
      /** Why the run stopped, with the node it stopped at when the message names one. */
      error: { message: string; nodeId?: string; issues?: unknown };
      trace: SimulatorTraceEntry[];
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseTestRunRequest(body: string): TestRunRequest {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new TestSendError(400, 'the body must be JSON');
  }
  if (!isRecord(value)) throw new TestSendError(400, 'the body must be a JSON object');
  const { workflow, who, profile, payload, startAt, overrides } = value;
  if (typeof workflow !== 'string' || workflow === '')
    throw new TestSendError(400, 'expected a workflow id');
  if (who !== undefined && typeof who !== 'string')
    throw new TestSendError(400, 'who must be an email address or user id');
  if (profile !== undefined && !isRecord(profile))
    throw new TestSendError(400, 'profile must be a JSON object');
  if (payload !== undefined && !isRecord(payload))
    throw new TestSendError(400, 'payload must be a JSON object');
  if (startAt !== undefined && (typeof startAt !== 'string' || Number.isNaN(Date.parse(startAt))))
    throw new TestSendError(400, 'startAt must be an ISO timestamp');
  if (overrides !== undefined) {
    const valid =
      isRecord(overrides) &&
      Object.values(overrides).every((v) => ['number', 'boolean', 'string'].includes(typeof v));
    if (!valid) throw new TestSendError(400, 'overrides must map node ids to decisions');
  }
  return {
    workflow,
    ...(typeof who === 'string' && who.trim() !== '' ? { who: who.trim() } : {}),
    ...(profile === undefined ? {} : { profile }),
    ...(payload === undefined ? {} : { payload }),
    ...(typeof startAt === 'string' ? { startAt } : {}),
    ...(overrides === undefined ? {} : { overrides: overrides as TestRunRequest['overrides'] }),
  };
}

const scalars = (record: Record<string, unknown> | undefined): Record<string, ScalarIR> => {
  const out: Record<string, ScalarIR> = {};
  for (const [key, value] of Object.entries(record ?? {})) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      out[key] = value;
  }
  return out;
};

/** The person `who` names: an exact email or user id in the People search, else by id. */
async function findPerson(stats: StatsSource, who: string): Promise<Person | null> {
  const wanted = who.toLowerCase();
  if (stats.people !== undefined) {
    const page = await stats.people({ search: who, limit: 20, offset: 0 });
    const exact = page.people.find(
      (person) => person.id === who || person.email?.toLowerCase() === wanted
    );
    if (exact !== undefined) return exact;
  }
  return (await stats.person?.(who)) ?? null;
}

interface StartingPoint {
  person: TestRunPerson;
  scenario: Pick<SimulatorScenario, 'devices' | 'suppressions' | 'initialEvents'>;
}

async function startingPoint(
  stats: StatsSource | undefined,
  request: TestRunRequest,
  startAt: number,
  sampleProfile: Record<string, unknown>,
  profileSchema: unknown,
  eventSchemas: Record<string, unknown> | undefined
): Promise<StartingPoint> {
  const who = request.who;
  const own = scalars(request.profile);
  const looksLikeEmail = who?.includes('@') === true;
  const madeUp = (): StartingPoint => ({
    person: {
      id: who !== undefined && !looksLikeEmail ? who : 'test-user',
      found: false,
      ...(looksLikeEmail ? { email: who } : {}),
      profile: { ...scalars(sampleProfile), ...(looksLikeEmail ? { email: who } : {}), ...own },
      optedOut: [],
      devices: 0,
      events: 0,
    },
    scenario: {},
  });
  if (who === undefined || stats === undefined) return madeUp();
  const found = await findPerson(stats, who);
  if (found === null) return madeUp();

  const fitted = fitProfile(
    {
      ...scalars(found.properties),
      ...(found.email === undefined ? {} : { email: found.email }),
    },
    profileSchema
  );
  const profile: Record<string, ScalarIR> = { ...fitted.profile, ...own };

  /* Opt-outs: a channel name is the whole channel, anything else a topic (of email and push). */
  const optedOut = [...(found.optedOut ?? [])];
  if (found.emailSubscription?.status === 'unsubscribed' && !optedOut.includes('email'))
    optedOut.push('email');
  const suppressions: Partial<Record<ChannelIR, true | string[]>> = {};
  const topics = optedOut.filter((entry) => !CHANNELS.has(entry));
  for (const channel of ['email', 'push'] as const)
    if (topics.length > 0) suppressions[channel] = topics;
  for (const entry of optedOut) if (CHANNELS.has(entry)) suppressions[entry as ChannelIR] = true;

  let owners: DeviceOwner[] = [];
  try {
    owners = (await stats.devices?.(found.id)) ?? [];
  } catch {
    owners = [];
  }
  const devices = owners
    .filter((owner) => owner.id === found.id)
    .flatMap((owner) => owner.devices)
    .filter((d): d is typeof d & { platform: 'ios' | 'android' | 'web' } =>
      ['ios', 'android', 'web'].includes(d.platform)
    )
    .map((d) => ({ token: d.token, platform: d.platform }));

  let timeline: TimelineItem[] = [];
  try {
    timeline = (await stats.timeline?.(found.id)) ?? [];
  } catch {
    timeline = [];
  }
  const initialEvents: SimulatorEventInput[] = timeline
    .filter((item): item is Extract<TimelineItem, { kind: 'event' }> => item.kind === 'event')
    .map((item) => ({ event: item.name, payload: item.payload, ts: Date.parse(item.at) }))
    .filter((item) => !Number.isNaN(item.ts) && item.ts <= startAt)
    /* History the contract no longer takes (an event since renamed or reshaped) is left out. */
    .filter((item) => eventSchemas === undefined || fits(eventSchemas[item.event], item.payload))
    .reverse();

  return {
    person: {
      id: found.id,
      found: true,
      ...(found.email === undefined ? {} : { email: found.email }),
      profile,
      optedOut,
      devices: devices.length,
      events: initialEvents.length,
      ...(fitted.dropped.length > 0 ? { dropped: fitted.dropped } : {}),
    },
    scenario: {
      ...(devices.length > 0 ? { devices } : {}),
      ...(Object.keys(suppressions).length > 0 ? { suppressions } : {}),
      ...(initialEvents.length > 0 ? { initialEvents } : {}),
    },
  };
}

/* --------------------------------- Samples -------------------------------- */

interface ZodLike {
  _zod?: { def?: Record<string, unknown> & { type?: string } };
}

/**
 * A value the schema accepts, made up from its zod definition: the first option of an enum,
 * `1` for a number, an address for an email. What a made-up person and their trigger event start
 * with, so a run goes through before anything is typed; optional fields are left out.
 */
export function sampleOf(schema: unknown, key = ''): unknown {
  const def = (schema as ZodLike | undefined)?._zod?.def;
  if (def === undefined) return undefined;
  const inner = (name: string) => sampleOf(def[name], key);
  switch (def.type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      const shape = (def.shape ?? {}) as Record<string, unknown>;
      for (const [field, child] of Object.entries(shape)) {
        if ((child as ZodLike)._zod?.def?.type === 'optional') continue;
        const value = sampleOf(child, field);
        if (value !== undefined) out[field] = value;
      }
      return out;
    }
    case 'enum':
      return Object.values((def.entries ?? {}) as Record<string, unknown>)[0];
    case 'literal':
      return (def.values as unknown[] | undefined)?.[0];
    case 'string':
      if (def.format === 'email' || /email/i.test(key)) return 'test@example.com';
      if (def.format === 'url' || /url/i.test(key)) return 'https://example.com';
      if (def.format === 'datetime') return new Date(0).toISOString();
      return key === '' ? 'test' : `test ${key}`;
    case 'number':
    case 'int':
    case 'bigint':
      return 1;
    case 'boolean':
      return true;
    case 'array':
      return [];
    case 'union':
      return sampleOf((def.options as unknown[] | undefined)?.[0], key);
    case 'pipe':
      return inner('in');
    case 'default':
    case 'prefault':
    case 'nullable':
    case 'readonly':
    case 'catch':
    case 'nonoptional':
      return inner('innerType');
    default:
      return undefined;
  }
}

/**
 * A stored profile as the contract takes it: fields it does not declare left out, and a field
 * whose stored value it refuses (an enum value since removed) left out too, and named, so a real
 * person's data runs rather than failing the whole run at entry.
 */
function fitProfile(
  profile: Record<string, ScalarIR>,
  schema: unknown
): { profile: Record<string, ScalarIR>; dropped: string[] } {
  const def = (schema as ZodLike | undefined)?._zod?.def;
  if (def?.type !== 'object') return { profile, dropped: [] };
  const shape = (def.shape ?? {}) as Record<
    string,
    { safeParse?: (v: unknown) => { success: boolean } } | undefined
  >;
  const kept: Record<string, ScalarIR> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(profile)) {
    const field = shape[key];
    if (field === undefined) continue;
    if (field.safeParse?.(value).success === false) dropped.push(key);
    else kept[key] = value;
  }
  return { profile: kept, dropped };
}

/** Whether a zod schema takes the value; false for no schema at all. */
const fits = (schema: unknown, value: unknown): boolean =>
  (schema as { safeParse?: (v: unknown) => { success: boolean } } | undefined)?.safeParse?.(value)
    .success === true;

const sampleObject = (schema: unknown): Record<string, unknown> => {
  const value = sampleOf(schema);
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
};

/** The node an engine error names: the interpreter prefixes them `[<instance> <node>]`. */
const NODE_IN_MESSAGE = /^\[test-run (\S+)\]\s*/;

/**
 * Runs are one at a time: the simulator stands its virtual clock in for `Date.now` while it
 * runs, which a second run interleaving with it would read.
 */
let queue: Promise<unknown> = Promise.resolve();

/** Who a test run starts from and with what, before it runs: what the Find step shows. */
export interface TestRunStart {
  person: TestRunPerson;
  /** The trigger payload the run would enter with; empty for a workflow not triggered by an event. */
  payload: Record<string, unknown>;
  /** The trigger event's name, if the workflow has one. */
  event?: string;
}

async function prepare(options: {
  config: unknown;
  request: TestRunRequest;
  stats: StatsSource | undefined;
  now?: number | undefined;
}) {
  const { config, request } = options;
  if (!isConfig(config)) throw new TestSendError(500, 'the project config did not load');
  const startAt =
    request.startAt === undefined ? (options.now ?? Date.now()) : Date.parse(request.startAt);
  const schemas = config.contract?.schemas as
    | { events?: Record<string, unknown>; profile?: unknown }
    | undefined;
  const start = await startingPoint(
    options.stats,
    request,
    startAt,
    sampleObject(schemas?.profile),
    schemas?.profile,
    schemas?.events
  );
  const simulator = createSimulator(config, { mockActions: true });
  let ir: ReturnType<typeof simulator.ir>;
  try {
    ir = simulator.ir(request.workflow);
  } catch {
    throw new TestSendError(404, `no workflow '${request.workflow}' is defined`);
  }
  /* Without a payload of the page's, a real person's own last one of the trigger event. */
  const triggerEvent = ir.trigger.type === 'event' ? ir.trigger.event : undefined;
  const lastOwn = [...(start.scenario.initialEvents ?? [])]
    .reverse()
    .find((item) => item.event === triggerEvent)?.payload;
  const eventSchema = triggerEvent === undefined ? undefined : schemas?.events?.[triggerEvent];
  /* Their own, unless the contract has since moved on from it; then a made-up one. */
  const ownFits =
    lastOwn !== undefined &&
    (eventSchema as { safeParse?: (v: unknown) => { success: boolean } } | undefined)?.safeParse?.(
      lastOwn
    ).success !== false;
  const payload: Record<string, unknown> =
    triggerEvent === undefined
      ? {}
      : (request.payload ?? (ownFits ? lastOwn : sampleObject(eventSchema)));
  const trigger =
    triggerEvent === undefined ? {} : { trigger: { event: triggerEvent, payload, ts: startAt } };
  const scenario: SimulatorScenario = {
    userId: start.person.id,
    instanceId: 'test-run',
    startAt,
    profile: start.person.profile,
    ...start.scenario,
    ...trigger,
    ...(request.overrides === undefined ? {} : { overrides: request.overrides }),
  };
  return { simulator, scenario, start, payload, startAt, triggerEvent };
}

/** Finds the person a test run would start from, and the data it would start with, without running. */
export async function findTestPerson(options: {
  config: unknown;
  request: TestRunRequest;
  stats: StatsSource | undefined;
  now?: number;
}): Promise<TestRunStart> {
  const { start, payload, triggerEvent } = await prepare(options);
  return {
    person: start.person,
    payload,
    ...(triggerEvent === undefined ? {} : { event: triggerEvent }),
  };
}

export async function runWorkflowTest(options: {
  config: unknown;
  request: TestRunRequest;
  stats: StatsSource | undefined;
  now?: number;
}): Promise<TestRunResult> {
  const { request } = options;
  const { simulator, scenario, start, payload, startAt } = await prepare(options);

  const run = queue.then(async (): Promise<TestRunResult> => {
    try {
      const result = await simulator.run(request.workflow, scenario);
      return {
        ok: true,
        person: start.person,
        payload,
        startAt,
        finalNow: result.finalNow,
        outcome: result.outcome,
        trace: result.trace,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const node = NODE_IN_MESSAGE.exec(message);
      const issues = (error as { issues?: unknown }).issues;
      return {
        ok: false,
        person: start.person,
        payload,
        startAt,
        error: {
          message: node === null ? message : message.slice(node[0].length),
          ...(node === null ? {} : { nodeId: node[1] }),
          ...(issues === undefined ? {} : { issues }),
        },
        /* The simulator hangs how far it got on the error: the page shows that much. */
        trace: (error as { trace?: SimulatorTraceEntry[] }).trace ?? [],
      };
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

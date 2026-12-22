import { embeddedHolds } from './condition/embedded';
import { type JourneyConfig, compileConfig } from './config';
import { type Contract, ContractValidationError, checkEvent } from './contract';
import { type Duration, durationIR } from './dsl/base';
import type { EventRef } from './dsl/refs';
import { RegistryActionInvoker } from './engine/actions';
import { hashToBucket } from './engine/bucket';
import { DEVICES_UPDATED_EVENT, payloadScalar, profileUpdatedEvent } from './engine/condition';
import { runJourney } from './engine/interpreter';
import type {
  EngineStep,
  FactSource,
  JourneyOutcome,
  OutboundMessage,
  PushDevice,
  SkipReason,
} from './engine/ports';
import { RECIPIENT_PROPERTY } from './engine/recipient';
import type { ChannelIR, ConditionIR, NodeIR, ScalarIR, WorkflowIR } from './ir';
import { registryValidator } from './templates';

/**
 * `sendwend/testing` — fast, deterministic in-memory journey simulator (S7).
 *
 * Runs compiled workflows from `workflow.config.ts` with a virtual clock (days elapse in
 * microseconds), validating events/profiles against `config.contract`, validating template props
 * against `config.templates`, executing `config.actions`, and collecting every message and
 * emitted event along with its virtual timestamp.
 */

export interface SimulatorOptions {
  /** Default start timestamp (ms epoch) when a scenario omits `startAt`. Defaults to `2026-01-01T12:00:00Z`. */
  startAt?: number;
  /**
   * Record custom actions (in `trace`) instead of running them: a test run must not reach the
   * systems an action writes to. Off by default, so a unit test runs them as the Worker would.
   */
  mockActions?: boolean;
}

export type SimulatorEventName = string | EventRef;

export interface SimulatorEventInput {
  event: SimulatorEventName;
  payload?: Record<string, unknown>;
  /** Explicit timestamp (ms epoch); defaults to `startAt` for `initialEvents`. */
  ts?: number;
}

export type SimulatorTimelineStep = (
  | {
      kind: 'event';
      event: SimulatorEventName;
      payload?: Record<string, unknown>;
    }
  | {
      kind: 'profile';
      patch: Record<string, ScalarIR | null | undefined>;
    }
  | {
      kind: 'devices';
      devices: readonly PushDevice[];
    }
  | {
      kind: 'suppressions';
      channel: ChannelIR;
      /** Topic name, or `'*'` / `null` / omitted for a channel-wide opt-out. */
      topic?: string | null;
      suppressed: boolean;
    }
) &
  ({ after: Duration; at?: never } | { at: number; after?: never });

export interface SimulatorScenario {
  /** User id for the simulated run (default `'sim-user'`). */
  userId?: string;
  /** Instance id for the simulated run (default `'sim-inst-1'`). */
  instanceId?: string;
  /** Initial profile properties before the workflow enters. */
  profile?: Record<string, ScalarIR>;
  /** Initial push devices registered for the user. */
  devices?: readonly PushDevice[];
  /**
   * Initial channel/topic suppressions: `true` suppresses the whole channel,
   * an array of topic strings suppresses those topics.
   */
  suppressions?: Partial<Record<ChannelIR, boolean | readonly string[]>>;
  /** Historical events that occurred before (or at) workflow entry. */
  initialEvents?: readonly SimulatorEventInput[];
  /** Trigger event that started the journey (for event-triggered workflows). */
  trigger?: {
    event: SimulatorEventName;
    payload?: Record<string, unknown>;
    /** Trigger timestamp; defaults to `startAt`. */
    ts?: number;
  };
  /** Virtual clock start time (ms epoch); defaults to simulator `startAt`. */
  startAt?: number;
  /** Chronological stream of events, profile patches, device updates, and opt-outs during the run. */
  timeline?: readonly SimulatorTimelineStep[];
  /**
   * Decisions to take in place of the ones the user's state would make, by node id, so any path
   * can be walked: a branch takes a case index (`-1` for its default arm), a filter `true`
   * (passes) or `false` (drops the user), a wait_until `true` (met at once) or `false` (times
   * out), a cohort an arm name. The trace marks each one `forced`.
   */
  overrides?: Readonly<Record<string, SimulatorOverride>>;
}

export type SimulatorOverride = number | boolean | string;

/**
 * Why a condition held or not, as it was evaluated: the groups with their parts, a segment with
 * its own condition, and for a profile or trigger-payload comparison the value that was read
 * (`null` when the person had none).
 */
export type ConditionExplanation =
  | { kind: 'and' | 'or' | 'not'; holds: boolean; children: ConditionExplanation[] }
  | { kind: 'segment'; segment: string; holds: boolean; children: ConditionExplanation[] }
  | { kind: 'leaf'; condition: ConditionIR; holds: boolean; actual?: ScalarIR | null };

/** What the run did, in order — what the Studio's test run draws on the canvas. */
export type SimulatorTraceEntry =
  | { kind: 'entered'; at: number }
  /** The instance reached a node. */
  | { kind: 'node'; nodeId: string; at: number }
  /**
   * A node decided where to go: a branch's case index (`-1`: the default arm), a filter's or a
   * wait_until's `true` / `false`, a random_delay's drawn milliseconds, a cohort's arm name.
   */
  | {
      kind: 'decision';
      nodeId: string;
      at: number;
      value: number | boolean | string;
      forced: boolean;
      /**
       * Each condition the node weighed, explained at the moment it decided: a branch's cases in
       * order, a filter's one. Absent for the other nodes.
       */
      explain?: ConditionExplanation[];
    }
  | { kind: 'message'; nodeId: string; at: number; message: OutboundMessage }
  | {
      kind: 'skipped';
      nodeId: string;
      at: number;
      channel: ChannelIR;
      template: string;
      reason: SkipReason;
    }
  | {
      kind: 'action';
      nodeId: string;
      at: number;
      action: string;
      args: Record<string, ScalarIR | undefined>;
      /** Recorded only (`SimulatorOptions.mockActions`), not run. */
      mocked: boolean;
    }
  | { kind: 'emitted'; at: number; event: string; payload: Record<string, ScalarIR | undefined> };

export interface SentMessage extends OutboundMessage {
  /** Virtual clock timestamp (ms epoch) when the copy was sent. */
  sentAt: number;
}

export interface EmittedEvent {
  event: string;
  payload: Record<string, ScalarIR | undefined>;
  id: string;
  at: number;
}

export interface SimulatorResult {
  outcome: JourneyOutcome;
  sent: SentMessage[];
  emitted: EmittedEvent[];
  finalNow: number;
  profile: Record<string, ScalarIR>;
  /** Every node reached and decision taken, in order. */
  trace: SimulatorTraceEntry[];
}

export interface JourneySimulator {
  /** Compiled IR for a workflow in `config`. */
  ir(workflowId: string): WorkflowIR;
  /**
   * Find a deterministic user id whose MurmurHash3 bucket lands in `armName` of a cohort node
   * (matched by its explicit `key` or structural node `id`).
   */
  userInCohort(
    workflowId: string,
    cohortKeyOrNodeId: string,
    armName: string,
    options?: { prefix?: string; maxAttempts?: number }
  ): string;
  /** Run one workflow instance end-to-end against the virtual clock and timeline. */
  run(workflowId: string, scenario?: SimulatorScenario): Promise<SimulatorResult>;
}

const DEFAULT_START_AT = Date.UTC(2026, 0, 1, 12, 0, 0);

function eventNameOf(ref: SimulatorEventName): string {
  return typeof ref === 'string' ? ref : ref.name;
}

function findCohort(
  nodes: readonly NodeIR[],
  keyOrId: string
): Extract<NodeIR, { type: 'cohort' }> | undefined {
  for (const node of nodes) {
    if (node.type === 'cohort') {
      if (node.key === keyOrId || node.id === keyOrId) return node;
      for (const arm of node.arms) {
        const nested = findCohort(arm.flow, keyOrId);
        if (nested !== undefined) return nested;
      }
    } else if (node.type === 'branch') {
      for (const c of node.cases) {
        const nested = findCohort(c.flow, keyOrId);
        if (nested !== undefined) return nested;
      }
      if (node.otherwise !== undefined) {
        const nested = findCohort(node.otherwise, keyOrId);
        if (nested !== undefined) return nested;
      }
    } else if (node.type === 'wait_until' && Array.isArray(node.onTimeout)) {
      const nested = findCohort(node.onTimeout, keyOrId);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

/** Every node of a flow, nested arms included, by id. */
function indexNodes(
  nodes: readonly NodeIR[],
  into = new Map<string, NodeIR>()
): Map<string, NodeIR> {
  for (const node of nodes) {
    into.set(node.id, node);
    if (node.type === 'branch') {
      for (const c of node.cases) indexNodes(c.flow, into);
      if (node.otherwise !== undefined) indexNodes(node.otherwise, into);
    } else if (node.type === 'cohort') {
      for (const arm of node.arms) indexNodes(arm.flow, into);
    } else if (node.type === 'wait_until' && Array.isArray(node.onTimeout)) {
      indexNodes(node.onTimeout, into);
    }
  }
  return into;
}

/** The events a condition waits for: its `performed` leaves under and / or, through segments. */
function performedEvents(
  condition: ConditionIR,
  segments: ReadonlyMap<string, ConditionIR>
): string[] {
  switch (condition.type) {
    case 'performed':
      return [condition.event];
    case 'and':
    case 'or':
      return condition.conditions.flatMap((child) => performedEvents(child, segments));
    case 'segment': {
      const named = segments.get(condition.segment);
      return named === undefined ? [] : performedEvents(named, segments);
    }
    default:
      return [];
  }
}

/** A step the interpreter names after a node's decision: `<node>:eval`, `:roll`, `:check:<n>`, `:final`. */
const DECISION_STEP = /^(.+):(eval|roll|check:\d+|final)$/;

function validateEventPayload(
  contract: Contract | undefined,
  event: string,
  payload: Record<string, unknown>
): Record<string, unknown> {
  if (contract === undefined) return payload;
  const verdict = checkEvent(contract, event, payload);
  if (!verdict.ok) throw new ContractValidationError(event, verdict.issues);
  return verdict.data;
}

function validateProfilePatch(
  contract: Contract | undefined,
  patch: Record<string, unknown>
): Record<string, unknown> {
  if (contract === undefined) return patch;
  const verdict = contract.parseProfilePatch(patch);
  if (!verdict.ok) throw new ContractValidationError('profile', verdict.issues);
  return verdict.data;
}

interface ScheduledItem {
  t: number;
  order: number;
  step: SimulatorTimelineStep;
  applied: boolean;
}

function channelsWokenBy(step: SimulatorTimelineStep): string[] {
  switch (step.kind) {
    case 'event':
      return [eventNameOf(step.event)];
    case 'profile':
      return Object.keys(step.patch).map((key) => profileUpdatedEvent(key));
    case 'devices':
      return [DEVICES_UPDATED_EVENT];
    case 'suppressions': {
      const channelWide = step.topic === undefined || step.topic === null || step.topic === '*';
      if (!channelWide) return [];
      if (step.channel === 'push') return [DEVICES_UPDATED_EVENT];
      const prop = RECIPIENT_PROPERTY[step.channel];
      return prop === undefined ? [] : [profileUpdatedEvent(prop)];
    }
  }
}

export function createSimulator<C extends Contract | undefined = Contract | undefined>(
  config: JourneyConfig<C>,
  options: SimulatorOptions = {}
): JourneySimulator {
  const bundle = compileConfig(config);
  const workflows = new Map<string, WorkflowIR>(bundle.workflows.map((w) => [w.id, w]));
  const segments = new Map(bundle.segments.map((s) => [s.id, s.condition]));
  const realActions = new RegistryActionInvoker(config.actions ?? []);
  const mockActions = options.mockActions === true;
  const validator = registryValidator(config.templates ?? {});
  const defaultStartAt = options.startAt ?? DEFAULT_START_AT;

  const ir = (workflowId: string): WorkflowIR => {
    const found = workflows.get(workflowId);
    if (found === undefined) {
      throw new Error(`createSimulator: unknown workflow '${workflowId}'`);
    }
    return found;
  };

  const userInCohort: JourneySimulator['userInCohort'] = (
    workflowId,
    cohortKeyOrNodeId,
    armName,
    opts = {}
  ) => {
    const workflow = ir(workflowId);
    const cohort = findCohort(workflow.flow, cohortKeyOrNodeId);
    if (cohort === undefined) {
      throw new Error(
        `createSimulator: cohort '${cohortKeyOrNodeId}' not found in workflow '${workflowId}'`
      );
    }
    const armIndex = cohort.arms.findIndex((arm) => arm.name === armName);
    if (armIndex === -1) {
      const names = cohort.arms.map((arm) => `'${arm.name}'`).join(', ');
      throw new Error(
        `createSimulator: arm '${armName}' not found in cohort '${cohortKeyOrNodeId}' (arms: ${names})`
      );
    }
    let start = 0;
    for (let i = 0; i < armIndex; i++) {
      start += Math.round(cohort.arms[i].weight * 100);
    }
    const end = start + Math.round(cohort.arms[armIndex].weight * 100);
    if (end <= start) {
      throw new Error(`createSimulator: arm '${armName}' has zero weight`);
    }
    const bucketKey = cohort.key ?? `${workflow.id}:${cohort.id}`;
    const prefix = opts.prefix ?? 'u';
    const maxAttempts = opts.maxAttempts ?? 100_000;
    for (let i = 0; i < maxAttempts; i++) {
      const candidate = `${prefix}${i}`;
      const bucket = hashToBucket(`${candidate}:${bucketKey}`);
      if (bucket >= start && bucket < end) return candidate;
    }
    throw new Error(
      `createSimulator: could not find a user in arm '${armName}' within ${maxAttempts} attempts`
    );
  };

  const run: JourneySimulator['run'] = async (workflowId, scenario = {}) => {
    const workflow = ir(workflowId);
    const userId = scenario.userId ?? 'sim-user';
    const instanceId = scenario.instanceId ?? 'sim-inst-1';
    const startAt = scenario.startAt ?? defaultStartAt;
    let now = startAt;

    const profile: Record<string, ScalarIR> = {};
    if (scenario.profile !== undefined) {
      const checked = validateProfilePatch(config.contract, scenario.profile);
      for (const [k, v] of Object.entries(checked)) {
        if (v !== undefined && v !== null) profile[k] = v as ScalarIR;
      }
    }

    let devices: PushDevice[] = [...(scenario.devices ?? [])];

    const suppressions = new Map<ChannelIR, Set<string>>();
    const setSuppression = (
      channel: ChannelIR,
      topic: string | null | undefined,
      suppressed: boolean
    ) => {
      const key = topic ?? '*';
      let set = suppressions.get(channel);
      if (suppressed) {
        if (set === undefined) {
          set = new Set();
          suppressions.set(channel, set);
        }
        set.add(key);
      } else {
        set?.delete(key);
      }
    };
    if (scenario.suppressions !== undefined) {
      for (const [channel, setting] of Object.entries(scenario.suppressions)) {
        if (setting === true) {
          setSuppression(channel as ChannelIR, '*', true);
        } else if (Array.isArray(setting)) {
          for (const topic of setting) setSuppression(channel as ChannelIR, topic, true);
        }
      }
    }

    const events: Array<{ event: string; payload: Record<string, unknown>; ts: number }> = [];
    for (const item of scenario.initialEvents ?? []) {
      const name = eventNameOf(item.event);
      const data = validateEventPayload(config.contract, name, item.payload ?? {});
      events.push({ event: name, payload: data, ts: item.ts ?? startAt });
    }

    let trigger: { event: string; ts: number } | undefined;
    let triggerPayload: Record<string, unknown> | undefined;
    if (scenario.trigger !== undefined) {
      const name = eventNameOf(scenario.trigger.event);
      const ts = scenario.trigger.ts ?? startAt;
      const data = validateEventPayload(config.contract, name, scenario.trigger.payload ?? {});
      trigger = { event: name, ts };
      triggerPayload = data;
      events.push({ event: name, payload: data, ts });
    }

    const scheduled: ScheduledItem[] = (scenario.timeline ?? [])
      .map((step, order) => ({
        t: step.at ?? startAt + durationIR(step.after).ms,
        order,
        step,
        applied: false,
      }))
      .sort((a, b) => a.t - b.t || a.order - b.order);

    const applyItem = (item: ScheduledItem) => {
      item.applied = true;
      const { step } = item;
      switch (step.kind) {
        case 'event': {
          const name = eventNameOf(step.event);
          const data = validateEventPayload(config.contract, name, step.payload ?? {});
          events.push({ event: name, payload: data, ts: item.t });
          break;
        }
        case 'profile': {
          const nonNull: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(step.patch)) {
            if (v === null || v === undefined) {
              delete profile[k];
            } else {
              nonNull[k] = v;
            }
          }
          if (Object.keys(nonNull).length > 0) {
            const checked = validateProfilePatch(config.contract, nonNull);
            for (const [k, v] of Object.entries(checked)) {
              if (v !== undefined && v !== null) profile[k] = v as ScalarIR;
            }
          }
          break;
        }
        case 'devices':
          devices = [...step.devices];
          break;
        case 'suppressions':
          setSuppression(step.channel, step.topic, step.suppressed);
          break;
      }
    };

    const advanceTo = (targetMs: number) => {
      if (targetMs > now) now = targetMs;
      for (const item of scheduled) {
        if (!item.applied && item.t <= now) applyItem(item);
      }
    };

    // Apply any timeline steps scheduled at or before startAt immediately
    advanceTo(startAt);

    const trace: SimulatorTraceEntry[] = [];
    const overrides = scenario.overrides ?? {};
    const nodes = indexNodes(workflow.flow);
    const decided = (
      nodeId: string,
      value: number | boolean | string,
      forced: boolean,
      explain?: ConditionExplanation[]
    ) => {
      trace.push({
        kind: 'decision',
        nodeId,
        at: now,
        value,
        forced,
        ...(explain === undefined ? {} : { explain }),
      });
    };

    /* The same question the interpreter asks (`holds` in engine/interpreter.ts), part by part. */
    const explainCondition = async (condition: ConditionIR): Promise<ConditionExplanation> => {
      switch (condition.type) {
        case 'and':
        case 'or': {
          const children = await Promise.all(condition.conditions.map(explainCondition));
          const holds =
            condition.type === 'and'
              ? children.every((child) => child.holds)
              : children.some((child) => child.holds);
          return { kind: condition.type, holds, children };
        }
        case 'not': {
          const child = await explainCondition(condition.condition);
          return { kind: 'not', holds: !child.holds, children: [child] };
        }
        case 'segment': {
          const named = segments.get(condition.segment);
          const children = named === undefined ? [] : [await explainCondition(named)];
          const holds = await facts.holds(condition, { now, triggerPayload: triggerPayload ?? {} });
          return { kind: 'segment', segment: condition.segment, holds, children };
        }
        default: {
          const holds = await facts.holds(condition, { now, triggerPayload: triggerPayload ?? {} });
          let actual: ScalarIR | null | undefined;
          if (condition.type === 'property') {
            actual = condition.path === 'userId' ? userId : (profile[condition.path] ?? null);
          } else if (condition.type === 'trigger_payload') {
            actual = payloadScalar(triggerPayload, condition.path) ?? null;
          }
          return { kind: 'leaf', condition, holds, ...(actual === undefined ? {} : { actual }) };
        }
      }
    };
    const explainAll = async (
      conditions: readonly ConditionIR[]
    ): Promise<ConditionExplanation[] | undefined> => {
      try {
        return await Promise.all(conditions.map(explainCondition));
      } catch {
        return undefined; // an explanation is an extra: never the reason a run fails
      }
    };

    /*
     * The interpreter names each decision's step after its node, so the decision is read, and
     * an override put in its place, here: the interpreter itself needs no test mode.
     */
    const decide = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
      const match = DECISION_STEP.exec(name);
      const node = match === null ? undefined : nodes.get(match[1]);
      if (match === null || node === undefined) return fn();
      const what = match[2];
      const forced = overrides[node.id];
      if (node.type === 'branch' && what === 'eval') {
        const value = typeof forced === 'number' ? forced : ((await fn()) as number);
        const explain = await explainAll(node.cases.map((c) => c.condition));
        decided(node.id, value, typeof forced === 'number', explain);
        return value as T;
      }
      if (node.type === 'filter' && what === 'eval') {
        const value = typeof forced === 'boolean' ? forced : ((await fn()) as boolean);
        const explain = await explainAll([node.condition]);
        decided(node.id, value, typeof forced === 'boolean', explain);
        return value as T;
      }
      if (node.type === 'random_delay' && what === 'roll') {
        const value = (await fn()) as number;
        decided(node.id, value, false);
        return value as T;
      }
      if (node.type === 'wait_until') {
        const final = what === 'final';
        if (forced === true) {
          /*
           * Met means the awaited events happened: they are put in the history now, so a later
           * branch on the same `performed` agrees with the wait.
           */
          for (const event of performedEvents(node.condition, segments)) {
            events.push({ event, payload: {}, ts: now });
          }
          decided(node.id, true, true);
          return true as T;
        }
        const value = forced === false ? null : await fn();
        if (value === true || final) decided(node.id, value === true, forced === false);
        return value as T;
      }
      return fn();
    };

    const cohortArm = (nodeId: string): string | undefined => {
      const node = nodes.get(nodeId);
      if (node?.type !== 'cohort') return undefined;
      const forced = overrides[nodeId];
      const valid = typeof forced === 'string' && node.arms.some((arm) => arm.name === forced);
      if (valid) {
        decided(nodeId, forced, true);
        return forced;
      }
      const bucket = hashToBucket(`${userId}:${node.key ?? `${workflow.id}:${node.id}`}`);
      let cumulative = 0;
      for (const arm of node.arms) {
        cumulative += Math.round(arm.weight * 100);
        if (bucket < cumulative) {
          decided(nodeId, arm.name, false);
          break;
        }
      }
      return undefined;
    };

    const actions = {
      async invoke(invocation: Parameters<RegistryActionInvoker['invoke']>[0]) {
        const nodeId = invocation.idempotencyKey.slice(instanceId.length + 1);
        trace.push({
          kind: 'action',
          nodeId,
          at: now,
          action: invocation.action,
          args: invocation.args,
          mocked: mockActions,
        });
        if (!mockActions) await realActions.invoke(invocation);
      },
    };

    let subscribed = new Set<string>();
    const step: EngineStep = {
      async do(name, fn) {
        return decide(name, fn);
      },
      async sleep(_name, ms) {
        if (ms > 0) advanceTo(now + ms);
      },
      async subscribe(_name, eventNames) {
        subscribed = new Set(eventNames);
      },
      async unsubscribe(_name) {
        subscribed.clear();
      },
      async waitForWake(_name, { deadlineMs }) {
        const wakeItem = scheduled.find(
          (item) =>
            !item.applied &&
            item.t <= deadlineMs &&
            channelsWokenBy(item.step).some((ch) => subscribed.has(ch))
        );
        if (wakeItem !== undefined) {
          advanceTo(wakeItem.t);
          return 'event';
        }
        advanceTo(deadlineMs);
        return 'timeout';
      },
    };

    const facts: FactSource = {
      async holds(condition, options) {
        return embeddedHolds(
          { userId, events, profile, devices, suppressions },
          { ...options, subject: userId, condition },
          segments
        );
      },
      async segments() {
        return segments;
      },
      async getProperty(path) {
        if (path === 'userId') return userId;
        return profile[path];
      },
      async listDevices() {
        return [...devices];
      },
      async isSuppressed(channel, topic) {
        const set = suppressions.get(channel);
        if (set === undefined) return false;
        if (set.has('*')) return true;
        return topic !== undefined && set.has(topic);
      },
    };

    const sent: SentMessage[] = [];
    const emitted: EmittedEvent[] = [];

    const realNow = Date.now;
    Date.now = () => now;
    try {
      const outcome = await runJourney(workflow, {
        // The simulator's person has one id: the subject is the user id
        subject: userId,
        instanceId,
        enteredAtMs: trigger?.ts ?? startAt,
        trigger,
        triggerPayload,
        step,
        facts,
        messages: {
          async send(message) {
            sent.push({ ...message, sentAt: now });
            trace.push({ kind: 'message', nodeId: message.nodeId, at: now, message });
          },
        },
        observer: {
          async started() {
            trace.push({ kind: 'entered', at: now });
          },
          async nodeReached(event) {
            trace.push({ kind: 'node', nodeId: event.nodeId, at: now });
          },
          async messageSkipped(message, reason) {
            trace.push({
              kind: 'skipped',
              nodeId: message.nodeId,
              at: now,
              channel: message.channel,
              template: message.template,
              reason,
            });
          },
        },
        cohortArm,
        events: {
          async emit(event, payload, id) {
            const clean: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(payload)) {
              if (v !== undefined) clean[k] = v;
            }
            const checked = validateEventPayload(config.contract, event, clean);
            events.push({ event, payload: checked, ts: now });
            emitted.push({ event, payload, id, at: now });
            trace.push({ kind: 'emitted', at: now, event, payload });
          },
        },
        actions,
        validator,
      });
      return { outcome, sent, emitted, finalNow: now, profile: { ...profile }, trace };
    } catch (error) {
      // How far the run got, for a caller that shows a failed run (the Studio's test run)
      if (error instanceof Error) Object.assign(error, { trace });
      throw error;
    } finally {
      Date.now = realNow;
    }
  };

  return { ir, userInCohort, run };
}

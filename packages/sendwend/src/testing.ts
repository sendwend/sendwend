import { type JourneyConfig, compileConfig } from './config';
import { type Contract, ContractValidationError, checkEvent } from './contract';
import { type Duration, durationIR } from './dsl/base';
import type { EventRef } from './dsl/refs';
import { RegistryActionInvoker } from './engine/actions';
import { hashToBucket } from './engine/bucket';
import { DEVICES_UPDATED_EVENT, matchesWhere, profileUpdatedEvent } from './engine/condition';
import { runJourney } from './engine/interpreter';
import type {
  EngineStep,
  FactSource,
  JourneyOutcome,
  OutboundMessage,
  PushDevice,
} from './engine/ports';
import { RECIPIENT_PROPERTY } from './engine/recipient';
import type { ChannelIR, NodeIR, ScalarIR, WorkflowIR } from './ir';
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
}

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
  const actions = new RegistryActionInvoker(config.actions ?? []);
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

    let subscribed = new Set<string>();
    const step: EngineStep = {
      async do(_name, fn) {
        return fn();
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
      async countEvents(event, opts) {
        let count = 0;
        for (const item of events) {
          if (item.event !== event) continue;
          if (opts?.sinceMs !== undefined && item.ts < opts.sinceMs) continue;
          if (opts?.untilMs !== undefined && item.ts > opts.untilMs) continue;
          if (opts?.where !== undefined && !matchesWhere(item.payload, opts.where)) continue;
          count++;
          if (opts?.atLeast !== undefined && count >= opts.atLeast) return count;
        }
        return count;
      },
      async getProperty(path) {
        if (path === 'userId') return userId;
        return profile[path];
      },
      async getSegmentCondition(name) {
        return segments.get(name);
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
        userId,
        instanceId,
        enteredAtMs: trigger?.ts ?? startAt,
        trigger,
        triggerPayload,
        step,
        facts,
        messages: {
          async send(message) {
            sent.push({ ...message, sentAt: now });
          },
        },
        events: {
          async emit(event, payload, id) {
            const clean: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(payload)) {
              if (v !== undefined) clean[k] = v;
            }
            const checked = validateEventPayload(config.contract, event, clean);
            events.push({ event, payload: checked, ts: now });
            emitted.push({ event, payload, id, at: now });
          },
        },
        actions,
        validator,
      });
      return { outcome, sent, emitted, finalNow: now, profile: { ...profile } };
    } finally {
      Date.now = realNow;
    }
  };

  return { ir, userInCohort, run };
}

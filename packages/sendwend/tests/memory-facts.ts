import { beforeAll } from 'vitest';
import { embeddedHolds } from '../src/condition/embedded';
import type { FactSource, HoldsOptions, PushDevice } from '../src/engine/ports';
import type { ChannelIR, ConditionIR, ScalarIR } from '../src/ir';

// The embedded Postgres starts once per file, in a second or more: paid here, not by the
// first test that asks a condition under its 5 s timeout
beforeAll(async () => {
  await new MemoryFacts().holds({ type: 'and', conditions: [] }, { now: 0 });
}, 30_000);

/**
 * A user's facts in memory, for engine tests: conditions are answered in SQL over them (on the
 * embedded Postgres `sendwend/testing` uses), as the engine answers them on the store.
 */
export class MemoryFacts implements FactSource {
  events: { name: string; ts: number; payload?: Record<string, unknown> }[] = [];
  props: Record<string, ScalarIR> = {};
  devices: PushDevice[] = [];
  /** Opt-outs as the store keeps them: `channel` for the whole channel, `channel:topic` for one topic. */
  suppressed = new Set<string>();
  definitions: ReadonlyMap<string, ConditionIR> = new Map();
  /** Every condition asked, in order. */
  readonly asked: ConditionIR[] = [];

  constructor(readonly userId = 'u_1') {}

  async holds(condition: ConditionIR, options: HoldsOptions): Promise<boolean> {
    this.asked.push(condition);
    const suppressions = new Map<ChannelIR, Set<string>>();
    for (const entry of this.suppressed) {
      const [channel, topic] = entry.split(':') as [ChannelIR, string | undefined];
      const set = suppressions.get(channel) ?? new Set<string>();
      set.add(topic ?? '*');
      suppressions.set(channel, set);
    }
    return embeddedHolds(
      {
        userId: this.userId,
        events: this.events.map((e) => ({ event: e.name, ts: e.ts, payload: e.payload ?? {} })),
        profile: this.props,
        devices: this.devices,
        suppressions,
      },
      { ...options, subject: this.userId, condition },
      this.definitions
    );
  }
  async segments(): Promise<ReadonlyMap<string, ConditionIR>> {
    return this.definitions;
  }
  async getProperty(path: string): Promise<ScalarIR | undefined> {
    return this.props[path];
  }
  async listDevices(): Promise<PushDevice[]> {
    return this.devices;
  }
  async isSuppressed(channel: string, topic?: string): Promise<boolean> {
    return (
      this.suppressed.has(channel) ||
      (topic !== undefined && this.suppressed.has(`${channel}:${topic}`))
    );
  }
}

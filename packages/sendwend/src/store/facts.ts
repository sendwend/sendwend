import { USER_ID_PROPERTY } from '../condition/compile';
import type { FactSource, PushDevice } from '../engine/ports';
import type { ScalarIR } from '../ir';
import type { JourneyStore } from './index';

/**
 * A journey's facts, read from the store: whoever owns the journey now (`owner`, which can change
 * when a visitor signs in), asked at each call. Conditions go to SQL whole (`conditionHolds`);
 * what is read here is only what a message needs (a prop, an address, the devices, an opt-out).
 */
export function storeFacts(store: JourneyStore, owner: () => Promise<string>): FactSource {
  return {
    async holds(condition, options) {
      return store.conditionHolds({ ...options, subject: await owner(), condition });
    },
    segments() {
      return store.segments.definitions();
    },
    async getProperty(path) {
      return profileScalar(store, await owner(), path);
    },
    async isSuppressed(channel, topic) {
      return store.isSuppressed(await owner(), channel, topic);
    },
    async listDevices(): Promise<PushDevice[]> {
      return store.listDevices(await owner());
    },
  };
}

/**
 * The scalar boundary. Everything downstream (resolved message props, subject placeholders,
 * recipient addresses) is typed ScalarIR, but nothing so far has checked that the stored JSON is
 * one: /ingest validates only that `props` is a plain object. So a non-scalar value, an explicit
 * null and a key found only on Object.prototype all read as absent, as they do in SQL.
 */
async function profileScalar(
  store: JourneyStore,
  subject: string,
  path: string
): Promise<ScalarIR | undefined> {
  // The system field: the user's own id, never stored in the profile (contract.user.userId);
  // absent for a visitor nobody has signed in as
  if (path === USER_ID_PROPERTY) return store.userIdOf(subject);
  const props: Record<string, unknown> | undefined = await store.getProfile(subject);
  if (props === undefined || !Object.hasOwn(props, path)) return undefined;
  const value = props[path];
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return undefined;
}

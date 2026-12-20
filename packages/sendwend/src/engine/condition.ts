import { conditionDependencies } from '../condition/compile';
import type { ConditionIR, ScalarIR } from '../ir';

/*
 * A journey's conditions are answered in SQL (condition/holds.ts, FactSource.holds). What is
 * left here is what the runtime needs around them: the wake-up channels a wait subscribes to,
 * and a trigger payload's values for message props.
 */

const scalarOf = (raw: unknown): ScalarIR | undefined =>
  typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean' ? raw : undefined;

/** The scalar at a dotted path of a payload; undefined when it is missing or not a scalar. */
export function payloadScalar(payload: unknown, path: string): ScalarIR | undefined {
  return scalarOf(valueAtPath(payload, path));
}

function valueAtPath(payload: unknown, path: string): unknown {
  let current: unknown = payload;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/**
 * Wake-up channel for profile changes: a property predicate has no event name
 * of its own, so subscriptions use this reserved name and the ingest router
 * fires it on every profile merge. The '$' prefix marks internal names — real
 * events may never use it (the router rejects them).
 */
export const PROFILE_UPDATED_EVENT = '$profile_updated';

/**
 * The wake-up channel for one profile property: `$profile_updated:<path>`. A property predicate
 * subscribes to its own property's channel, and a merge fires one per property it patched —
 * so an identify that touches `plan` does not wake a wait on `email`.
 */
export function profileUpdatedEvent(path: string): string {
  return `${PROFILE_UPDATED_EVENT}:${path}`;
}

/**
 * Wake-up channel for device changes: a device registered for the user, moved to another account
 * or was unbound or removed (`POST /devices`, `/devices/unbind`, `/devices/remove`). `reachable('push')` subscribes to it.
 */
export const DEVICES_UPDATED_EVENT = '$devices_updated';

/**
 * The set of event names a condition cares about — what wait_until subscribes to for wake-ups:
 * what it reads, as compile.ts finds it. A `performed` contributes its event; a profile property
 * its property's channel (`profileUpdatedEvent(path)`, so a merge touching that property wakes
 * the wait and one touching another does not), a recipient address included; push devices the
 * device channel. Segments are expanded with the deployed definitions.
 */
export function relevantEvents(
  condition: ConditionIR,
  segments: ReadonlyMap<string, ConditionIR>
): string[] {
  const read = conditionDependencies(condition, segments);
  return [
    ...read.events,
    ...[...read.properties].map(profileUpdatedEvent),
    ...(read.devices ? [DEVICES_UPDATED_EVENT] : []),
  ];
}

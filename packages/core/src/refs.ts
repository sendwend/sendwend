import type { Scalar } from './wire';

/**
 * Reference tables — the DSL's only two type-injection points (drizzle's
 * column-object pattern): `u = user<UserProperty>()` and `e = event<Event>()`.
 * Every other function in the DSL is generic-free and reads types off these
 * references.
 *
 * Type technique: phantom types. `UserPropertyRef<T>` carries the property's
 * type in an optional, never-assigned `__t` — purely so free functions like
 * `eq` can infer T from the reference. At runtime a ref is just
 * `{ type, path }`, produced by a Proxy on property access.
 */

/**
 * Event name → payload shape, supplied by the app (its analytics schema).
 * Constrained to `object` rather than `Record`: interfaces have no implicit
 * index signature, so a Record constraint would reject an interface-defined
 * schema. Event names come from `keyof E`, payloads from `E[N]`.
 */
export type EventMap = object;

/**
 * Base shape of user properties; the app extends it with concrete fields.
 * `email` is optional: a profile can exist before (or without) an address,
 * and an email step refuses to send when the recipient is missing.
 */
export interface UserPropertyBase {
  userId: string;
  email?: string;
}

/**
 * User-property reference (drizzle's column equivalent), shared by predicates
 * (eq/gt/…) and message-prop personalization. The phantom type __t is how a
 * free function reads the property's type off the reference.
 */
export interface UserPropertyRef<T> {
  readonly type: 'user_property';
  readonly path: string;
  readonly __t?: T;
}

/** Event reference: the argument to `performed` and `trigger.event`. */
export interface EventRef<P = unknown> {
  readonly type: 'event_ref';
  readonly name: string;
  readonly __p?: P;
}

/** Property reference table: `u.subscription_status` is a UserPropertyRef. */
export type UserRefs<U> = { readonly [K in keyof U]-?: UserPropertyRef<U[K]> };

/** Event reference table: `e.purchase` is an EventRef. */
export type EventRefs<E> = { readonly [K in keyof E]-?: EventRef<E[K]> };

/**
 * Build the reference tables: the app calls each once in its schema module and
 * exports the result (implemented with a Proxy — property access *is* the reference).
 */
export function user<U extends UserPropertyBase>(): UserRefs<U> {
  return new Proxy({} as UserRefs<U>, {
    get: (_target, prop) =>
      typeof prop === 'symbol' ? undefined : { type: 'user_property', path: prop },
  });
}

export function event<E extends EventMap>(): EventRefs<E> {
  return new Proxy({} as EventRefs<E>, {
    get: (_target, prop) =>
      typeof prop === 'symbol' ? undefined : { type: 'event_ref', name: prop },
  });
}

/** An impossible field cannot be supplied indirectly through a reference either. */
export type PropInput<T> = [T] extends [never]
  ? never
  : T | UserPropertyRef<T> | TriggerPayloadRef<T>;
export type PropsInput<P> = { [K in keyof P]: PropInput<P[K]> };

/** Props may be omitted when a template declares none, and are required when it does. */
export type MessageArgs<P> =
  Record<string, never> extends P ? [props?: PropsInput<P>] : [props: PropsInput<P>];

/* ------------------------------ payload references ----------------------------- */

/** Where a payload ref keeps its own state so no field name can collide with it. */
export const PAYLOAD_PATH: unique symbol = Symbol('workflow.payloadPath');

/** Event-payload reference handed to `where` callbacks (`(p) => eq(p.platform, 'web')`). */
export interface PayloadRef<T> {
  readonly [PAYLOAD_PATH]: string;
  readonly __t?: T;
}

/** A payload field ref that is itself an object also acts as a table of its sub-field refs. */
export type PayloadRefNode<T> = [NonNullable<T>] extends [never]
  ? PayloadRef<T>
  : [NonNullable<T>] extends [object]
    ? PayloadRef<T> & {
        readonly [
          K in keyof NonNullable<T> & string as [NonNullable<T>[K]] extends [never] ? never : K
        ]-?: PayloadRefNode<NonNullable<T>[K]>;
      }
    : PayloadRef<T>;

/** Payload reference table for an event's payload P. */
export type PayloadRefs<P> = [P] extends [object]
  ? {
      readonly [K in keyof P & string as [P[K]] extends [never] ? never : K]-?: PayloadRefNode<
        P[K]
      >;
    }
  : Record<string, PayloadRef<unknown>>;

/** @internal used by performed() and trigger.event() to hand `p` to a where callback */
export function payloadRefs<P>(prefix = ''): PayloadRefs<P> {
  return new Proxy({} as PayloadRefs<P>, {
    get: (_target, prop) => {
      if (prop === PAYLOAD_PATH) return prefix;
      if (typeof prop === 'symbol') return undefined;
      return payloadRefs(prefix === '' ? prop : `${prefix}.${prop}`);
    },
  });
}

/* --------------------------- trigger payload references -------------------------- */

/** Where a trigger payload ref keeps its own state so no field name can collide with it. */
export const TRIGGER_REF: unique symbol = Symbol('workflow.triggerRef');

/** A field of the event that started the journey (`t.payload.<field>`). */
export interface TriggerPayloadRef<T> {
  readonly [TRIGGER_REF]: { readonly event: string; readonly path: string };
  readonly __t?: T;
}

/** A trigger payload field that is itself an object also acts as a table of its sub-field refs. */
export type TriggerPayloadRefNode<T> = [NonNullable<T>] extends [never]
  ? TriggerPayloadRef<T>
  : [NonNullable<T>] extends [object]
    ? TriggerPayloadRef<T> & {
        readonly [
          K in keyof NonNullable<T> & string as [NonNullable<T>[K]] extends [never] ? never : K
        ]-?: TriggerPayloadRefNode<NonNullable<T>[K]>;
      }
    : TriggerPayloadRef<T>;

/** The table `t.payload` is, for a triggering event whose payload is P. */
export type TriggerPayloadRefs<P> = [P] extends [object]
  ? {
      readonly [
        K in keyof P & string as [P[K]] extends [never] ? never : K
      ]-?: TriggerPayloadRefNode<P[K]>;
    }
  : Record<string, TriggerPayloadRef<unknown>>;

/** @internal used by trigger.event() to build `t.payload` */
export function triggerPayloadRefs<P>(eventName: string, prefix = ''): TriggerPayloadRefs<P> {
  return new Proxy({} as TriggerPayloadRefs<P>, {
    get: (_target, prop) => {
      if (prop === TRIGGER_REF) return { event: eventName, path: prefix };
      if (typeof prop === 'symbol') return undefined;
      return triggerPayloadRefs(eventName, prefix === '' ? prop : `${prefix}.${prop}`);
    },
  });
}

/** @internal the event and path behind a trigger payload ref; undefined for anything else */
export function triggerRefOf(value: unknown): { event: string; path: string } | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  return (value as Partial<TriggerPayloadRef<unknown>>)[TRIGGER_REF];
}

/** Structural IR prop value shape (matches `PropValueIR` in `sendwend`). */
export type PropValueIRShape =
  | Scalar
  | { type: 'user_property'; path: string }
  | { type: 'trigger_payload'; event: string; path: string };

/**
 * @internal Message props, an emitted payload or action args as IR values. A
 * user-property ref is already its own IR; a trigger payload ref is a Proxy,
 * so it is replaced by the plain value reference it stands for. Explicit
 * `undefined` entries are skipped so optional JS variables do not fail IR parsing.
 */
export function propValuesIR(values: object | undefined): Record<string, PropValueIRShape> {
  const out: Record<string, PropValueIRShape> = {};
  for (const [key, value] of Object.entries(values ?? {})) {
    if (value === undefined) continue;
    const ref = triggerRefOf(value);
    out[key] =
      ref === undefined
        ? (value as PropValueIRShape)
        : { type: 'trigger_payload', event: ref.event, path: ref.path };
  }
  return out;
}

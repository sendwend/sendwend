import * as z from 'zod/mini';
import type * as core from 'zod/v4/core';
import { type EventRefs, type UserRefs, event, user } from './refs';

/**
 * `defineContract({ events, serverEvents?, profile, subscriptions? })` — the producer/engine
 * contract as Zod schemas, written once in a package both sides import.
 *
 * - `events` holds client-forwardable events (or all events when `serverEvents` is omitted);
 * - `serverEvents` (optional) holds events only the server may emit (purchases, sign_up, disputes,
 *   trials) — separate at both the type level and runtime (`isClientEvent` / `isServerEvent`),
 *   so client analytics forwarding can check `contract.isClientEvent(name)` in one line and cannot
 *   forge a server event;
 * - `contract.events` / `contract.user` are the DSL's typed reference tables (`e.purchase`, `u.name`),
 *   covering both `events` and `serverEvents`;
 * - `contract.parseEvent` returns both `data` and a branded `event` value that `JourneyClient.ingest`
 *   and `JourneyClient.queue` accept directly without casting.
 */

type ObjectSchema = core.$ZodObject;

/** The declared fields of an object schema — without a loose object's `[key: string]: unknown`. */
export type DeclaredOutput<S> =
  S extends core.$ZodObject<infer Shape>
    ? core.$InferObjectOutput<Shape, core.$strict['out']>
    : never;

/** Combined map of client `events` and `serverEvents`. */
export type AllEvents<
  E extends Record<string, ObjectSchema>,
  SE extends Record<string, ObjectSchema>,
> = {
  [K in keyof E | keyof SE]: K extends keyof SE ? SE[K] : K extends keyof E ? E[K] : never;
};

/** Forbids an event name from being declared in both `events` and `serverEvents`. */
export type NoEventOverlap<E, SE> = {
  [K in keyof SE]: K extends keyof E
    ? "event is already declared in 'events' — declare it in either 'events' or 'serverEvents', not both"
    : SE[K];
};

/** Subscription topics a producer and the engine agree on: content categories ('offers', 'tips'). */
export interface SubscriptionsDefinition<T extends string> {
  topics: readonly T[];
}

export interface ContractDefinition<
  E extends Record<string, ObjectSchema>,
  P extends ObjectSchema,
  T extends string = never,
  // oxlint-disable-next-line typescript/no-generated-empty-object-type
  SE extends Record<string, ObjectSchema> = Record<never, never>,
> {
  events: E;
  /**
   * Events only the server emits from trusted state (payments, account creation, webhooks).
   * Separated from `events` so client analytics forwarding can reject them with
   * `contract.isClientEvent(name)`. An event name cannot appear in both `events` and `serverEvents`.
   */
  serverEvents?: SE & NoEventOverlap<E, SE>;
  profile: P;
  /** The topics, e.g. `{ topics: ['promotions', 'newsletter'] }`; none without it (transactional only). */
  subscriptions?: SubscriptionsDefinition<T>;
}

/** One rejected field, with the dotted path the producer can fix. */
export interface ContractIssue {
  path: string;
  message: string;
}

export type ContractResult<T> = { ok: true; data: T } | { ok: false; issues: ContractIssue[] };

/** Brand marking an event already validated against a specific `Contract`. */
export const VALIDATED_EVENT: unique symbol = Symbol('sendwend.validatedEvent');

/**
 * A dynamically parsed event validated against contract `C`: accepted directly by
 * `JourneyClient.ingest` and `JourneyClient.queue` (`{ ...parsed.event, id, ts }`) without `as never`.
 */
export interface ValidatedEvent<C = unknown> {
  readonly [VALIDATED_EVENT]: C;
  readonly event: string;
  readonly payload: Record<string, unknown>;
}

export type ParsedEventResult<T, C> =
  | { ok: true; data: T; event: ValidatedEvent<C> }
  | { ok: false; issues: ContractIssue[] };

export interface Contract<
  E extends Record<string, ObjectSchema> = Record<string, ObjectSchema>,
  P extends ObjectSchema = ObjectSchema,
  T extends string = string,
  SE extends Record<string, ObjectSchema> = Record<string, ObjectSchema>,
> {
  readonly kind: 'journey-contract';
  /** The declared subscription topics (`subscriptions.topics`), empty when none were declared. */
  readonly topics: readonly T[];
  isTopic(topic: string): topic is T;
  /** The DSL's event reference table: `e.purchase` — covers both `events` and `serverEvents`. */
  readonly events: EventRefs<{
    [K in keyof AllEvents<E, SE>]: DeclaredOutput<AllEvents<E, SE>[K]>;
  }>;
  /** The DSL's user-property reference table: `u.name`, plus the system `u.userId`. */
  readonly user: UserRefs<DeclaredOutput<P> & { userId: string }>;
  /** The raw schemas, for hosts that need them (validation, docs). */
  readonly schemas: {
    /** Every event schema (both `events` and `serverEvents`). */
    readonly events: AllEvents<E, SE>;
    readonly clientEvents: E;
    readonly serverEvents: SE;
    readonly profile: P;
  };
  /** Every event name the contract declares (both `events` and `serverEvents`). */
  readonly eventNames: readonly (keyof AllEvents<E, SE> & string)[];
  /** Event names declared in `events` (eligible for client forwarding). */
  readonly clientEventNames: readonly (keyof E & string)[];
  /** Event names declared in `serverEvents` (server-only). */
  readonly serverEventNames: readonly (keyof SE & string)[];
  isEvent(name: string): name is keyof AllEvents<E, SE> & string;
  isClientEvent(name: string): name is keyof E & string;
  isServerEvent(name: string): name is keyof SE & string;
  /** Validate one event's payload; returns `data` and a branded `event` for `JourneyClient`. */
  parseEvent<K extends keyof AllEvents<E, SE> & string>(
    name: K,
    payload: unknown
  ): ParsedEventResult<core.output<AllEvents<E, SE>[K]>, Contract<E, P, T, SE>>;
  /**
   * Validate a profile merge patch: omitted fields stay as they are,
   * `null` removes a field, every provided value is checked against its field
   * schema, and an undeclared field is refused — a patch, never a full parse
   * that would fill defaults over fields the caller did not send.
   */
  parseProfilePatch(patch: unknown): ContractResult<ProfilePatch<P>>;
}

/** A patch over the profile: any subset of fields, `null` to remove one. */
export type ProfilePatch<P> = { [K in keyof DeclaredOutput<P>]?: DeclaredOutput<P>[K] | null };

/** Payload type of one event, for producers: `EventPayload<typeof contract, 'purchase'>`. */
export type EventPayload<C, K extends string> =
  C extends Contract<infer E, ObjectSchema, string, infer SE>
    ? K extends keyof AllEvents<E, SE>
      ? core.input<AllEvents<E, SE>[K]>
      : never
    : never;

/** The topics a contract declares, as a union: `Topic<typeof contract>`; `never` without any. */
export type Topic<C> =
  C extends Contract<Record<string, ObjectSchema>, ObjectSchema, infer T> ? T : never;

/** A topic id: what goes in a URL, a JSON key and a database column, so no spaces or specials. */
const TOPIC_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export function defineContract<
  E extends Record<string, ObjectSchema>,
  P extends ObjectSchema,
  const T extends string = never,
  // oxlint-disable-next-line typescript/no-generated-empty-object-type
  SE extends Record<string, ObjectSchema> = Record<never, never>,
>(definition: ContractDefinition<E, P, T, SE>): Contract<E, P, T, SE> {
  const topics = [...(definition.subscriptions?.topics ?? [])];
  const seen = new Set<string>();
  for (const topic of topics) {
    if (typeof topic !== 'string' || !TOPIC_ID.test(topic)) {
      throw new TypeError(
        `contract subscriptions.topics: '${topic as string}' is not a topic id (letters, digits, '_', '-' and '.', starting with a letter or digit)`
      );
    }
    if (seen.has(topic)) {
      throw new TypeError(`contract subscriptions.topics lists '${topic}' twice`);
    }
    seen.add(topic);
  }

  const clientEvents = definition.events;
  const serverEvents = (definition.serverEvents ?? {}) as SE;
  const allEvents: Record<string, ObjectSchema> = {};

  for (const [name, schema] of Object.entries(clientEvents)) {
    if (name.startsWith('$')) {
      throw new TypeError(`contract event '${name}': names starting with $ are reserved`);
    }
    assertJsonSchema(schema, `event '${name}'`, true);
    allEvents[name] = schema;
  }
  for (const [name, schema] of Object.entries(serverEvents)) {
    if (name.startsWith('$')) {
      throw new TypeError(`contract serverEvent '${name}': names starting with $ are reserved`);
    }
    if (Object.hasOwn(clientEvents, name)) {
      throw new TypeError(
        `contract serverEvent '${name}' is already declared in events — declare it in either 'events' or 'serverEvents', not both`
      );
    }
    assertJsonSchema(schema, `serverEvent '${name}'`, true);
    allEvents[name] = schema;
  }

  assertJsonSchema(definition.profile, 'profile', true);
  const profileDef = definition.profile._zod.def as core.$ZodObjectDef;
  const profileShape = profileDef.shape;
  if (Object.hasOwn(profileShape, 'userId')) {
    throw new TypeError(
      `contract profile.userId: 'userId' is reserved for the user's identity and cannot be declared as a profile field`
    );
  }
  for (const [field, schema] of Object.entries(profileShape)) {
    assertFlatScalar(schema, `profile.${field}`);
  }
  const profileCatchall = profileDef.catchall;
  const strictProfile = profileCatchall?._zod.def.type === 'never';

  const clientNames = Object.keys(clientEvents) as (keyof E & string)[];
  const serverNames = Object.keys(serverEvents) as (keyof SE & string)[];
  const names = Object.keys(allEvents) as (keyof AllEvents<E, SE> & string)[];

  const contract: Contract<E, P, T, SE> = {
    kind: 'journey-contract',
    events: event() as never,
    user: user() as never,
    schemas: {
      events: allEvents as AllEvents<E, SE>,
      clientEvents,
      serverEvents,
      profile: definition.profile,
    },
    eventNames: names,
    clientEventNames: clientNames,
    serverEventNames: serverNames,
    topics,
    isTopic: (topic): topic is T => seen.has(topic),
    isEvent: (name): name is keyof AllEvents<E, SE> & string => Object.hasOwn(allEvents, name),
    isClientEvent: (name): name is keyof E & string => Object.hasOwn(clientEvents, name),
    isServerEvent: (name): name is keyof SE & string => Object.hasOwn(serverEvents, name),
    parseEvent(name, payload) {
      if (!Object.hasOwn(allEvents, name)) {
        return { ok: false, issues: [{ path: '', message: `unknown event '${name}'` }] };
      }
      const parsed = z.safeParse(allEvents[name], payload);
      if (!parsed.success) return { ok: false, issues: prefixed('', parsed.error) };
      const data = parsed.data as core.output<AllEvents<E, SE>[typeof name]>;
      return {
        ok: true,
        data,
        event: {
          [VALIDATED_EVENT]: contract,
          event: name,
          payload: data,
        },
      };
    },
    parseProfilePatch(patch) {
      if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
        return { ok: false, issues: [{ path: '', message: 'props must be an object' }] };
      }
      const issues: ContractIssue[] = [];
      const data: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(patch)) {
        if (!Object.hasOwn(profileShape, field)) {
          // userId is the request's identity, not a profile field
          if (strictProfile || field === 'userId') {
            issues.push({ path: field, message: 'not a declared profile field' });
          } else if (profileCatchall !== undefined) {
            // z.looseObject / .catchall(schema): validate non-null values and keep flat scalars only
            if (value === null) {
              data[field] = null;
            } else {
              const result = z.safeParse(profileCatchall, value);
              if (!result.success) {
                issues.push(...prefixed(field, result.error));
              } else if (
                typeof result.data === 'string' ||
                (typeof result.data === 'number' && Number.isFinite(result.data)) ||
                typeof result.data === 'boolean'
              ) {
                data[field] = result.data;
              } else {
                issues.push({
                  path: field,
                  message: 'profile value must be a string, finite number, boolean, or null',
                });
              }
            }
          }
          // Default z.object (profileCatchall === undefined): strip undeclared keys, matching Zod
          continue;
        }
        if (value === null) {
          data[field] = null;
          continue;
        }
        const result = z.safeParse(profileShape[field], value);
        if (result.success) data[field] = result.data;
        else issues.push(...prefixed(field, result.error));
      }
      return issues.length > 0 ? { ok: false, issues } : { ok: true, data: data as never };
    },
  };
  return contract;
}

/**
 * An event the contract refuses — raised for events a journey emits itself
 * (`.sendEvent()`), which never pass the HTTP ingest: they go through the same
 * check, and a refusal is deterministic, so it is not retried.
 */
export class ContractValidationError extends Error {
  override readonly name = 'ContractValidationError';
  constructor(
    readonly event: string,
    readonly issues: ContractIssue[]
  ) {
    super(
      `event '${event}' refused by the contract: ${issues
        .map((i) => `${i.path || '(root)'} ${i.message}`)
        .join('; ')}`
    );
  }
}

/** The one check every event passes, from HTTP or from a journey: declared, and its payload parses. */
export function checkEvent(
  contract: Contract,
  name: string,
  payload: unknown
): ContractResult<Record<string, unknown>> {
  if (!contract.isEvent(name)) {
    return {
      ok: false,
      issues: [{ path: '', message: `'${String(name)}' is not in the contract` }],
    };
  }
  const result = contract.parseEvent(name, payload);
  return result.ok ? { ok: true, data: result.data } : result;
}

export function isContract(value: unknown): value is Contract {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'journey-contract'
  );
}

function prefixed(prefix: string, error: core.$ZodError): ContractIssue[] {
  return error.issues.map((issue) => ({
    path: [prefix, ...issue.path.map(String)].filter((p) => p !== '').join('.'),
    message: issue.message,
  }));
}

/* ---------------------------- supported schemas ---------------------------- */

const ALLOWED = new Set([
  'object',
  'array',
  'tuple',
  'union',
  'intersection',
  'record',
  'optional',
  'nullable',
  'readonly',
  'nonoptional',
  'string',
  'number',
  'boolean',
  'null',
  'enum',
  'literal',
  'unknown',
  'any',
  'never',
]);

const REFUSED_CHECKS = new Set(['custom', 'overwrite']);

function assertJsonSchema(schema: unknown, where: string, top = false): void {
  const def = (schema as { _zod?: { def?: core.$ZodTypeDef } } | null | undefined)?._zod?.def;
  if (def === undefined) throw new TypeError(`contract ${where}: not a Zod schema`);
  if (top && def.type !== 'object') {
    throw new TypeError(
      `contract ${where}: must be an object schema (z.looseObject / z.strictObject)`
    );
  }
  if (!ALLOWED.has(def.type)) {
    throw new TypeError(
      `contract ${where}: ${def.type} schemas are not supported (input and output must mean the same JSON, parsed synchronously)`
    );
  }
  if ((def as { coerce?: boolean }).coerce === true) {
    throw new TypeError(`contract ${where}: coercion (z.coerce) is not supported`);
  }
  for (const check of def.checks ?? []) {
    if (REFUSED_CHECKS.has(check._zod.def.check)) {
      throw new TypeError(
        `contract ${where}: ${check._zod.def.check === 'overwrite' ? 'value-changing checks (.overwrite, .trim, …)' : 'custom refinements'} are not supported`
      );
    }
  }
  const children: [string, unknown][] = [];
  switch (def.type) {
    case 'object': {
      const object = def as core.$ZodObjectDef;
      for (const [k, v] of Object.entries(object.shape)) children.push([`${where}.${k}`, v]);
      if (object.catchall !== undefined) children.push([`${where}.*`, object.catchall]);
      break;
    }
    case 'optional':
    case 'nullable':
    case 'readonly':
    case 'nonoptional':
      children.push([where, (def as unknown as { innerType: unknown }).innerType]);
      break;
    case 'array':
      children.push([`${where}[]`, (def as core.$ZodArrayDef).element]);
      break;
    case 'tuple': {
      const tuple = def as core.$ZodTupleDef;
      tuple.items.forEach((item, index) => children.push([`${where}[${index}]`, item]));
      if (tuple.rest !== null) children.push([`${where}[…]`, tuple.rest]);
      break;
    }
    case 'union':
      for (const option of (def as core.$ZodUnionDef).options) children.push([where, option]);
      break;
    case 'intersection': {
      const intersection = def as core.$ZodIntersectionDef;
      children.push([where, intersection.left], [where, intersection.right]);
      break;
    }
    case 'record': {
      const record = def as core.$ZodRecordDef;
      children.push([`${where}{key}`, record.keyType], [`${where}{}`, record.valueType]);
      break;
    }
    default:
      break;
  }
  for (const [path, child] of children) assertJsonSchema(child, path);
}

const SCALARS = new Set(['string', 'number', 'boolean', 'enum', 'literal']);

function assertFlatScalar(schema: unknown, where: string): void {
  let def = (schema as core.$ZodType)._zod.def;
  if (def.type === 'optional') def = (def as core.$ZodOptionalDef).innerType._zod.def;
  if (!SCALARS.has(def.type)) {
    throw new TypeError(
      `contract ${where}: profile fields must be flat scalars (string, number, boolean, enum, literal), got ${def.type}`
    );
  }
}

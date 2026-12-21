import * as z from 'zod/mini';
import type * as core from 'zod/v4/core';
import type { Contract, Topic } from './contract';
import { type EmailAddress, assertEmailMetadata, assertTemplateTopic } from './template-rules';
import type { Scalar } from './wire';

/**
 * Core template definitions — `emailTemplate`, `pushTemplate` and `templatesFor(contract)`.
 * Kept completely free of React, Discord/Slack SDK types, and any renderer so shared contract
 * packages depend only on `zod`.
 */

/** A strict Zod object schema of scalar fields — the accepted shape of `props`. */
export type PropsSchema = core.$ZodObject;

/** What a push template's `content` returns: the notification itself. */
export interface PushContent {
  title: string;
  body: string;
  /** Rich image URL (iOS attachment / Android BigPicture). */
  image?: string;
  /** Where a tap leads: the page a browser push opens (the site's root when absent). */
  url?: string;
}

/** The channels a template can be declared for. */
export type TemplateChannel = 'email' | 'push' | 'discord' | 'slack';

export interface TemplateBase<S extends PropsSchema> {
  /** Wire identity, unique per channel. */
  readonly id: string;
  /** Display name in the studio (not the email subject, not the notification title). */
  readonly title: string;
  readonly description?: string | undefined;
  readonly props: S;
  /** Sample props for the studio; parsed against `props` when the template is declared. */
  readonly preview: core.input<S>;
  /** At-most-once (`'skip'`, default) or at-least-once (`'resend'`). */
  readonly redelivery?: 'skip' | 'resend' | undefined;
}

/**
 * Whether what a copy says must not be kept: a sign-in code, a password reset link. The engine
 * records such a copy as it records any other (sent, delivered, opened) but keeps no copy of its
 * content — no subject, title, body or recipient address in `message_content`. False by default.
 */
export interface SensitiveOption {
  readonly sensitive?: boolean | undefined;
}

/** Who an email comes from and where it leads: declared on each template. */
export interface EmailMetadata {
  readonly from: EmailAddress;
  /** Where replies go; left out, the email has no Reply-To. */
  readonly replyTo?: EmailAddress | undefined;
  /** This template's unsubscribe link; left out, the config's `email.unsubscribeUrl` (if any). */
  readonly unsubscribeUrl?: string | undefined;
}

export type TemplateTopic<T extends string = string> =
  | {
      readonly topic: T;
      readonly transactional?: "give either 'topic' or 'transactional: true', not both";
    }
  | {
      readonly transactional: true;
      readonly topic?: "a topic the contract declares, or none: 'topic' and 'transactional: true' are exclusive";
    }
  | {
      readonly 'topic | transactional': "every template says what it is: 'topic: <id>' (one the contract declares) or 'transactional: true'";
      readonly topic?: never;
      readonly transactional?: never;
    };

export type EmailTemplateTopic<T extends string = string> =
  | {
      readonly topic: T;
      readonly transactional?: "give either 'topic' or 'transactional: true', not both";
      readonly unsubscribeUrl?: string;
    }
  | {
      readonly transactional: true;
      readonly topic?: "a topic the contract declares, or none: 'topic' and 'transactional: true' are exclusive";
      readonly unsubscribeUrl?: "a transactional email has no unsubscribe link, so it takes no 'unsubscribeUrl'";
    }
  | {
      readonly 'topic | transactional': "every template says what it is: 'topic: <id>' (one the contract declares) or 'transactional: true'";
      readonly topic?: never;
      readonly transactional?: never;
      readonly unsubscribeUrl?: string;
    };

export interface EmailTemplate<
  S extends PropsSchema = PropsSchema,
  T extends string = string,
  Id extends string = string,
>
  extends TemplateBase<S>, EmailMetadata, SensitiveOption {
  /** Wire identity, unique per channel: the literal the definition gave (`'sign_in_code'`). */
  readonly id: Id;
  readonly kind: 'email-template';
  readonly version: 1;
  /** The subject line: as written, or from the parsed props (see `EmailSubject`). */
  readonly subject: EmailSubject<core.output<S>>;
  /** The subscription topic the email belongs to; null for a transactional email. */
  readonly topic: T | null;
  /** The email body: a component over the parsed props (rendered by `sendwend/react-email`). */
  readonly component: (props: Readonly<core.output<S>>) => unknown;
}

export interface PushTemplate<
  S extends PropsSchema = PropsSchema,
  T extends string = string,
  Id extends string = string,
>
  extends TemplateBase<S>, SensitiveOption {
  /** Wire identity, unique per channel: the literal the definition gave. */
  readonly id: Id;
  readonly kind: 'push-template';
  readonly version: 1;
  /** The subscription topic the push belongs to; null for a transactional push. */
  readonly topic: T | null;
  /** The notification, from the parsed props. Synchronous and pure; its result is checked before sending. */
  readonly content: (props: Readonly<core.output<S>>) => PushContent;
}

/**
 * An email's subject: a fixed string, or a function of the parsed props — the same props the
 * component renders with — so it can follow a `locale` prop (or any other) the way the body does.
 * Synchronous and pure, like a push template's `content`; its result must be a non-empty string.
 */
export type EmailSubject<P = Record<string, unknown>> = string | ((props: Readonly<P>) => string);

/** Strips a Promise return out of the accepted callback types: async content is rejected at the type level. */
export type Sync<T> = T extends Promise<unknown> ? never : T;

export interface EmailTemplateBase<S extends PropsSchema, Id extends string = string> {
  id: Id;
  title: string;
  description?: string;
  from: EmailAddress;
  replyTo?: EmailAddress;
  props: S;
  /** A string, or `(props) => string` over the parsed props (see `EmailSubject`). */
  subject: string | ((props: NoInfer<Readonly<core.output<S>>>) => Sync<string>);
  preview: NoInfer<core.input<S>>;
  component: (props: NoInfer<Readonly<core.output<S>>>) => unknown;
  /** See `TemplateBase.redelivery`: `'resend'` opts the template into at-least-once. */
  redelivery?: 'skip' | 'resend';
  /** See `SensitiveOption`: `true` keeps no copy of what each email said. False by default. */
  sensitive?: boolean;
}

export type EmailTemplateDefinition<
  S extends PropsSchema,
  T extends string = string,
  Id extends string = string,
> = EmailTemplateBase<S, Id> & EmailTemplateTopic<T>;

export interface PushTemplateBase<S extends PropsSchema, R, Id extends string = string> {
  id: Id;
  title: string;
  description?: string;
  props: S;
  preview: NoInfer<core.input<S>>;
  content: (props: NoInfer<Readonly<core.output<S>>>) => Sync<R> & PushContent;
  /** See `TemplateBase.redelivery`: `'resend'` opts the template into at-least-once. */
  redelivery?: 'skip' | 'resend';
  /** See `SensitiveOption`: `true` keeps no copy of what each push said. False by default. */
  sensitive?: boolean;
}

export type PushTemplateDefinition<
  S extends PropsSchema,
  R,
  T extends string = string,
  Id extends string = string,
> = PushTemplateBase<S, R, Id> & TemplateTopic<T>;

export function emailTemplate<
  S extends PropsSchema,
  T extends string = never,
  const Id extends string = string,
>(definition: EmailTemplateDefinition<S, T, Id>): EmailTemplate<S, T, Id> {
  return declareEmail(definition, undefined);
}

export function pushTemplate<
  S extends PropsSchema,
  R extends PushContent,
  T extends string = never,
  const Id extends string = string,
>(definition: PushTemplateDefinition<S, R, T, Id>): PushTemplate<S, T, Id> {
  return declarePush(definition, undefined);
}

/**
 * The template factories bound to a contract: `emailTemplate` and `pushTemplate` with `topic`
 * typed by the contract's `subscriptions.topics`.
 */
export function templatesFor<C extends Contract>(
  contract: C
): {
  emailTemplate: <
    S extends PropsSchema,
    T extends Topic<C> = never,
    const Id extends string = string,
  >(
    definition: EmailTemplateDefinition<S, T, Id>
  ) => EmailTemplate<S, T, Id>;
  pushTemplate: <
    S extends PropsSchema,
    R extends PushContent,
    T extends Topic<C> = never,
    const Id extends string = string,
  >(
    definition: PushTemplateDefinition<S, R, T, Id>
  ) => PushTemplate<S, T, Id>;
} {
  return {
    emailTemplate: (definition) => declareEmail(definition, contract),
    pushTemplate: (definition) => declarePush(definition, contract),
  };
}

function declareEmail<S extends PropsSchema, T extends string, Id extends string>(
  definition: EmailTemplateDefinition<S, T, Id>,
  contract: Contract | undefined
): EmailTemplate<S, T, Id> {
  assertTemplateId(definition.id, 'emailTemplate');
  const where = `emailTemplate('${definition.id}')`;
  assertEmailMetadata(definition, where);
  assertDeclaredTopic(definition, where, contract);
  assertSupportedSchema(definition.props, definition.title);
  parsePreview(definition.props, definition.preview, 'email', definition.title);
  assertEmailSubject(definition, where);
  assertSensitive(definition, where);
  const { topic, transactional, ...rest } = definition as EmailTemplateBase<S, Id> & {
    topic?: T;
    transactional?: true;
    unsubscribeUrl?: string;
  };
  void transactional;
  return { kind: 'email-template', version: 1, ...rest, topic: topic ?? null };
}

function declarePush<
  S extends PropsSchema,
  R extends PushContent,
  T extends string,
  Id extends string,
>(
  definition: PushTemplateDefinition<S, R, T, Id>,
  contract: Contract | undefined
): PushTemplate<S, T, Id> {
  assertTemplateId(definition.id, 'pushTemplate');
  const where = `pushTemplate('${definition.id}')`;
  assertTemplateTopic(definition, where, 'push');
  assertDeclaredTopic(definition, where, contract);
  assertSupportedSchema(definition.props, definition.title);
  parsePreview(definition.props, definition.preview, 'push', definition.title);
  assertSensitive(definition, where);
  const { topic, transactional, ...rest } = definition as PushTemplateBase<S, R, Id> & {
    topic?: T;
    transactional?: true;
  };
  void transactional;
  return {
    kind: 'push-template',
    version: 1,
    ...rest,
    topic: topic ?? null,
  } as unknown as PushTemplate<S, T, Id>;
}

function assertSensitive(definition: { sensitive?: unknown }, where: string): void {
  const { sensitive } = definition;
  if (sensitive !== undefined && typeof sensitive !== 'boolean') {
    throw new TypeError(`${where}: 'sensitive' must be true or false (leave it out for false)`);
  }
}

function assertDeclaredTopic(
  definition: { topic?: unknown },
  where: string,
  contract: Contract | undefined
): void {
  const { topic } = definition;
  if (contract === undefined || typeof topic !== 'string' || contract.topics.includes(topic)) {
    return;
  }
  const list =
    contract.topics.length === 0
      ? 'the contract declares no topics (defineContract({ subscriptions: { topics: [...] } }))'
      : `the contract declares ${contract.topics.map((t) => `'${t}'`).join(', ')}`;
  throw new TypeError(`${where}: topic '${topic}' is not declared — ${list}`);
}

export function assertTemplateId(id: unknown, factory: string): void {
  if (!isTemplateId(id)) {
    throw new TypeError(`${factory}(): 'id' must be a non-empty string`);
  }
}

export function isTemplateId(id: unknown): id is string {
  return typeof id === 'string' && id.trim() !== '';
}

export function isMarkedTemplate(value: unknown, kind: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === kind &&
    (value as { version?: unknown }).version === 1
  );
}

export function isEmailTemplate(value: unknown): value is EmailTemplate {
  return isMarkedTemplate(value, 'email-template');
}

export function isPushTemplate(value: unknown): value is PushTemplate {
  return isMarkedTemplate(value, 'push-template');
}

/* ------------------------------- validation -------------------------------- */

/** One failed field, with the dotted path the studio and the logs show. */
export interface TemplateIssue {
  path: string;
  message: string;
}

/** A template refused its input (`phase: 'props'`) or returned invalid content (`phase: 'content'`). */
export class TemplateValidationError extends Error {
  override readonly name = 'TemplateValidationError';
  constructor(
    readonly channel: TemplateChannel,
    readonly template: string,
    readonly phase: 'props' | 'content',
    readonly issues: TemplateIssue[]
  ) {
    super(
      `${channel} template '${template}' ${phase === 'props' ? 'rejected its props' : 'returned invalid content'}: ${issues
        .map((i) => `${i.path || '(root)'} ${i.message}`)
        .join('; ')}`
    );
  }
}

export function issuesOf(error: core.$ZodError): TemplateIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

/** Parse message props against a template's schema. Throws `TemplateValidationError`. */
export function parseTemplateProps<S extends PropsSchema>(
  template: {
    readonly kind: 'email-template' | 'push-template' | 'discord-template' | 'slack-template';
    readonly id: string;
    readonly props: S;
  },
  props: Record<string, unknown>
): core.output<S> {
  const channel: TemplateChannel =
    template.kind === 'email-template'
      ? 'email'
      : template.kind === 'push-template'
        ? 'push'
        : template.kind === 'discord-template'
          ? 'discord'
          : 'slack';
  const result = z.safeParse(template.props, props);
  if (!result.success) {
    throw new TemplateValidationError(channel, template.id, 'props', issuesOf(result.error));
  }
  return result.data;
}

const pushContentSchema = z.strictObject({
  title: z.string(),
  body: z.string(),
  image: z.optional(z.string()),
  url: z.optional(z.string()),
});

/** Run a push template's content over parsed props and check the notification it returns. */
export function renderPushContent(
  template: PushTemplate,
  props: Record<string, unknown>
): PushContent {
  const parsed = parseTemplateProps(template, props);
  const output: unknown = template.content(parsed);
  const result = z.safeParse(pushContentSchema, output);
  if (!result.success) {
    throw new TemplateValidationError('push', template.id, 'content', issuesOf(result.error));
  }
  return result.data;
}

/**
 * The subject an email is sent with, from props already parsed against the template's schema:
 * the string as written, or the function's result. A function that returns anything but a
 * non-empty string throws `TemplateValidationError` (`phase: 'content'`).
 */
export function renderEmailSubject<P>(
  template: { readonly id: string; readonly subject: EmailSubject<P> },
  parsed: P
): string {
  const { subject } = template;
  if (typeof subject === 'string') return subject;
  const output: unknown = subject(parsed);
  if (typeof output !== 'string' || output.trim() === '') {
    throw new TemplateValidationError('email', template.id, 'content', [
      {
        path: 'subject',
        message:
          typeof output === 'string'
            ? 'subject() returned an empty string'
            : `subject() must return a string, got ${output instanceof Promise ? 'a Promise' : typeof output}`,
      },
    ]);
  }
  return output;
}

/** A declared subject is a non-empty string, or a function that gives one for the preview props. */
function assertEmailSubject(
  definition: { id: string; subject: unknown; props: PropsSchema; preview: unknown },
  where: string
): void {
  const { subject } = definition;
  if (typeof subject === 'string') {
    if (subject.trim() === '')
      throw new TypeError(`${where}: 'subject' must be a non-empty string`);
    return;
  }
  if (typeof subject !== 'function') {
    throw new TypeError(`${where}: 'subject' must be a string or a function of the props`);
  }
  renderEmailSubject(
    definition as { id: string; subject: EmailSubject },
    z.parse(definition.props, definition.preview) as Record<string, unknown>
  );
}

export function parsePreview(
  schema: PropsSchema,
  preview: unknown,
  channel: TemplateChannel,
  title: string
): void {
  const result = z.safeParse(schema, preview);
  if (!result.success) {
    throw new TemplateValidationError(
      channel,
      title,
      'props',
      issuesOf(result.error).map((i) => Object.assign(i, { message: `preview: ${i.message}` }))
    );
  }
}

/* ---------------------------- supported schemas ---------------------------- */

const SCALAR_TYPES = new Set(['string', 'number', 'boolean', 'enum']);

/** Throws when `schema` is outside the v1 subset. */
export function assertSupportedSchema(schema: unknown, where: string): void {
  const fail = (reason: string): never => {
    throw new TypeError(`template '${where}': unsupported props schema — ${reason}`);
  };
  const def = (schema as { _zod?: { def?: core.$ZodTypeDef } } | null | undefined)?._zod?.def;
  if (def?.type !== 'object') fail('props must be a z.strictObject({...})');
  const object = def as core.$ZodObjectDef;
  if (object.catchall?._zod.def.type !== 'never') {
    fail(
      'props must be strict (z.strictObject): unknown fields would be dropped or passed through'
    );
  }
  rejectCustomChecks(object, where, fail);
  for (const [field, value] of Object.entries(object.shape)) {
    let fieldDef = value._zod.def;
    if (fieldDef.type === 'optional') {
      rejectCustomChecks(fieldDef, `${where}.${field}`, fail);
      fieldDef = (fieldDef as core.$ZodOptionalDef).innerType._zod.def;
    }
    if (fieldDef.type === 'literal') {
      const values = (fieldDef as core.$ZodLiteralDef<core.util.Literal>).values;
      if (!values.every((v) => ['string', 'number', 'boolean'].includes(typeof v))) {
        fail(`field '${field}' is a literal of a non-scalar value`);
      }
    } else if (!SCALAR_TYPES.has(fieldDef.type)) {
      fail(
        `field '${field}' is ${fieldDef.type}; only string, number, boolean, enum and literal fields (optionally .optional()) are supported`
      );
    }
    if ((fieldDef as { coerce?: boolean }).coerce === true) {
      fail(`field '${field}' coerces its input (z.coerce), which would change what the props mean`);
    }
    rejectCustomChecks(fieldDef, `${where}.${field}`, fail);
  }
}

function rejectCustomChecks(def: core.$ZodTypeDef, where: string, fail: (reason: string) => never) {
  for (const check of def.checks ?? []) {
    if (check._zod.def.check === 'custom') {
      fail(`'${where}' uses a custom refinement, which the template subset does not support`);
    }
    if (check._zod.def.check === 'overwrite') {
      fail(
        `'${where}' changes the value (.overwrite, .trim, .toLowerCase, …), which the template subset does not support`
      );
    }
  }
}

/** The scalar props a template accepts, as the IR resolves them before parsing. */
export type ResolvedProps = Record<string, Scalar | undefined>;

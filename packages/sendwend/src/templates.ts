import {
  type EmailTemplate,
  type PropsSchema,
  type PushTemplate,
  type ResolvedProps,
  type Sync,
  type TemplateBase,
  type TemplateChannel,
  TemplateValidationError,
  assertSupportedSchema,
  assertTemplateId,
  isEmailTemplate,
  isMarkedTemplate,
  isPushTemplate,
  isTemplateId,
  issuesOf,
  parsePreview,
  parseTemplateProps,
  renderEmailSubject,
  renderPushContent,
} from '@sendwend/core';
import type { Block, KnownBlock } from '@slack/types';
import type { RESTPostAPIWebhookWithTokenJSONBody } from 'discord-api-types/v10';
import * as z from 'zod/mini';
import type * as core from 'zod/v4/core';

export {
  type EmailMetadata,
  type EmailSubject,
  type EmailTemplate,
  type EmailTemplateBase,
  type EmailTemplateDefinition,
  type EmailTemplateTopic,
  type PropsSchema,
  type PushContent,
  type PushTemplate,
  type PushTemplateBase,
  type PushTemplateDefinition,
  type ResolvedProps,
  type TemplateChannel,
  type TemplateIssue,
  type TemplateTopic,
  TemplateValidationError,
  assertSupportedSchema,
  emailTemplate,
  isEmailTemplate,
  isPushTemplate,
  parseTemplateProps,
  pushTemplate,
  renderEmailSubject,
  renderPushContent,
  templatesFor,
} from '@sendwend/core';

/** A Discord webhook message (`discord-api-types`): content, embeds, username, allowed mentions… */
export type DiscordContent = RESTPostAPIWebhookWithTokenJSONBody;

/** A Slack incoming-webhook message: the fallback `text` and, usually, Block Kit `blocks`. */
export interface SlackContent {
  /** Shown in notifications and wherever blocks cannot be; required even with blocks. */
  text: string;
  blocks?: (KnownBlock | Block)[];
  username?: string;
  icon_emoji?: string;
  icon_url?: string;
  mrkdwn?: boolean;
  unfurl_links?: boolean;
  unfurl_media?: boolean;
}

/**
 * Escapes user-controlled text for Slack `mrkdwn` (`&`, `<`, `>`), preventing control sequences
 * like `<!channel>`, `<!here>` or forged `<https://...|links>` in team alerts.
 */
export function escapeSlack(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * Escapes user-controlled text for Discord markdown (`\`, `*`, `_`, `~`, `|`, `` ` ``) and breaks
 * `@` mentions (`@everyone`, `@here`, `<@id>`) with a zero-width space. Mentions are additionally
 * disabled by default in `DiscordWebhookSender` (`allowed_mentions: { parse: [] }`).
 */
export function escapeDiscord(text: string): string {
  return text
    .replaceAll('\\', '\\\\')
    .replace(/[*_~|`]/g, '\\$&')
    .replaceAll('@', '@\u200b');
}

interface WebhookTemplateBase<S extends PropsSchema, Env> extends TemplateBase<S> {
  readonly version: 1;
  // A method, so a template typed by the host's Env still fits a registry of any Env
  webhook(env: Env): string | undefined;
}

export interface DiscordTemplate<
  S extends PropsSchema = PropsSchema,
  Env = Record<string, unknown>,
> extends WebhookTemplateBase<S, Env> {
  readonly kind: 'discord-template';
  /** The message, from the parsed props. Synchronous and pure; checked before sending. */
  readonly content: (props: Readonly<core.output<S>>) => DiscordContent;
}

export interface SlackTemplate<
  S extends PropsSchema = PropsSchema,
  Env = Record<string, unknown>,
> extends WebhookTemplateBase<S, Env> {
  readonly kind: 'slack-template';
  /** The message, from the parsed props. Synchronous and pure; checked before sending. */
  readonly content: (props: Readonly<core.output<S>>) => SlackContent;
}

export interface WebhookTemplateDefinition<S extends PropsSchema, Env, C> {
  id: string;
  title: string;
  description?: string;
  props: S;
  preview: NoInfer<core.input<S>>;
  /** The webhook URL, read from the Worker's environment when a message is sent. */
  webhook: (env: Env) => string | undefined;
  content: (props: NoInfer<Readonly<core.output<S>>>) => Sync<C>;
  /** See `TemplateBase.redelivery`: `'resend'` opts the template into at-least-once. */
  redelivery?: 'skip' | 'resend';
}

/** Declare a Discord webhook template. Throws when `props` is unsupported or `preview` does not parse. */
export function discordTemplate<S extends PropsSchema, Env = Record<string, unknown>>(
  definition: WebhookTemplateDefinition<S, Env, DiscordContent>
): DiscordTemplate<S, Env> {
  assertTemplateId(definition.id, 'discordTemplate');
  assertSupportedSchema(definition.props, definition.title);
  parsePreview(definition.props, definition.preview, 'discord', definition.title);
  return { kind: 'discord-template', version: 1, ...definition };
}

/** Declare a Slack webhook template. Throws when `props` is unsupported or `preview` does not parse. */
export function slackTemplate<S extends PropsSchema, Env = Record<string, unknown>>(
  definition: WebhookTemplateDefinition<S, Env, SlackContent>
): SlackTemplate<S, Env> {
  assertTemplateId(definition.id, 'slackTemplate');
  assertSupportedSchema(definition.props, definition.title);
  parsePreview(definition.props, definition.preview, 'slack', definition.title);
  return { kind: 'slack-template', version: 1, ...definition };
}

export function isDiscordTemplate(value: unknown): value is DiscordTemplate {
  return isMarkedTemplate(value, 'discord-template');
}

export function isSlackTemplate(value: unknown): value is SlackTemplate {
  return isMarkedTemplate(value, 'slack-template');
}

/** Any declared template. */
export type AnyTemplate = EmailTemplate | PushTemplate | DiscordTemplate | SlackTemplate;

export const CHANNEL_OF: Record<AnyTemplate['kind'], TemplateChannel> = {
  'email-template': 'email',
  'push-template': 'push',
  'discord-template': 'discord',
  'slack-template': 'slack',
};

/** Any template definition, whatever its channel. */
export function isTemplate(value: unknown): value is AnyTemplate {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.hasOwn(CHANNEL_OF, (value as { kind?: unknown }).kind as string) &&
    (value as { version?: unknown }).version === 1
  );
}

/* --------------------------------- registry -------------------------------- */

export interface TemplateRegistry<T extends string = string> {
  readonly email?: Readonly<Record<string, EmailTemplate<PropsSchema, T>>>;
  readonly push?: Readonly<Record<string, PushTemplate<PropsSchema, T>>>;
  readonly discord?: Readonly<Record<string, DiscordTemplate<PropsSchema, never>>>;
  readonly slack?: Readonly<Record<string, SlackTemplate<PropsSchema, never>>>;
}

export interface ChannelTemplate {
  email: EmailTemplate;
  push: PushTemplate;
  discord: DiscordTemplate;
  slack: SlackTemplate;
}

const IS_TEMPLATE: Record<TemplateChannel, (value: unknown) => boolean> = {
  email: isEmailTemplate,
  push: isPushTemplate,
  discord: isDiscordTemplate,
  slack: isSlackTemplate,
};

export function indexTemplates<C extends TemplateChannel>(
  channel: C,
  registry: Readonly<Record<string, unknown>> | undefined
): ReadonlyMap<string, ChannelTemplate[C]> {
  const index = new Map<string, ChannelTemplate[C]>();
  const paths = new Map<string, string>();
  for (const [name, entry] of Object.entries(registry ?? {})) {
    const path = `templates.${channel}.${name}`;
    if (!IS_TEMPLATE[channel](entry)) {
      throw new TypeError(`${path} is not a ${channel} template`);
    }
    const id = (entry as AnyTemplate).id;
    if (!isTemplateId(id)) throw new TypeError(`${path} has no id`);
    const previous = paths.get(id);
    if (previous !== undefined) {
      throw new TypeError(
        `${channel} template id '${id}' is registered twice: ${previous} and ${path}`
      );
    }
    paths.set(id, path);
    index.set(id, entry as ChannelTemplate[C]);
  }
  return index;
}

export function lookupTemplate<T>(index: ReadonlyMap<string, T>, channel: string, id: string): T {
  const template = index.get(id);
  if (template === undefined) throw new Error(`${channel} template '${id}' is not registered`);
  return template;
}

/* ------------------------------- validation -------------------------------- */

const discordContentSchema = z.looseObject({
  content: z.optional(z.string().check(z.maxLength(2000))),
  embeds: z.optional(z.array(z.looseObject({}))),
});

const slackContentSchema = z.looseObject({
  text: z.string().check(z.minLength(1)),
  blocks: z.optional(z.array(z.looseObject({ type: z.string() }))),
});

export function renderDiscordContent(
  template: DiscordTemplate,
  props: Record<string, unknown>
): DiscordContent {
  const output: unknown = template.content(parseTemplateProps(template, props));
  const result = z.safeParse(discordContentSchema, output);
  const empty =
    result.success &&
    !result.data.content &&
    (result.data.embeds?.length ?? 0) === 0 &&
    (output as { poll?: unknown; components?: unknown[] }).poll === undefined &&
    ((output as { components?: unknown[] }).components?.length ?? 0) === 0;
  if (!result.success || empty) {
    const issues = result.success
      ? [{ path: '', message: 'a Discord message needs content, an embed, a poll or components' }]
      : issuesOf(result.error);
    throw new TemplateValidationError('discord', template.id, 'content', issues);
  }
  return output as DiscordContent;
}

export function renderSlackContent(
  template: SlackTemplate,
  props: Record<string, unknown>
): SlackContent {
  const output: unknown = template.content(parseTemplateProps(template, props));
  const result = z.safeParse(slackContentSchema, output);
  if (!result.success) {
    throw new TemplateValidationError('slack', template.id, 'content', issuesOf(result.error));
  }
  return output as SlackContent;
}

export function registryValidator(registry: TemplateRegistry): {
  validate(message: { channel: string; template: string; props: ResolvedProps }): ResolvedProps;
  describe(message: {
    channel: string;
    template: string;
  }): { topic?: string | null; redelivery?: 'resend' | 'skip'; sensitive?: true } | undefined;
} {
  const email = indexTemplates('email', registry.email);
  const push = indexTemplates('push', registry.push);
  const discord = indexTemplates('discord', registry.discord);
  const slack = indexTemplates('slack', registry.slack);
  return {
    validate({ channel, template, props }) {
      if (channel === 'email') {
        const entry = lookupTemplate(email, 'email', template);
        const parsed = parseTemplateProps(entry, props);
        renderEmailSubject(entry, parsed);
        return parsed as ResolvedProps;
      }
      if (channel === 'push') {
        const entry = lookupTemplate(push, 'push', template);
        renderPushContent(entry, props);
        return parseTemplateProps(entry, props) as ResolvedProps;
      }
      if (channel === 'discord') {
        const entry = lookupTemplate(discord, 'discord', template);
        renderDiscordContent(entry, props);
        return parseTemplateProps(entry, props) as ResolvedProps;
      }
      if (channel === 'slack') {
        const entry = lookupTemplate(slack, 'slack', template);
        renderSlackContent(entry, props);
        return parseTemplateProps(entry, props) as ResolvedProps;
      }
      return props;
    },
    describe({ channel, template }) {
      const resend = (entry: { redelivery?: 'skip' | 'resend' | undefined }) =>
        entry.redelivery === undefined ? {} : { redelivery: entry.redelivery };
      if (channel === 'email' || channel === 'push') {
        const entry = (channel === 'email' ? email : push).get(template);
        if (entry === undefined) return undefined;
        return {
          topic: entry.topic,
          ...resend(entry),
          ...(entry.sensitive === true ? { sensitive: true as const } : {}),
        };
      }
      if (channel === 'discord' || channel === 'slack') {
        const entry = (channel === 'discord' ? discord : slack).get(template);
        return entry === undefined ? undefined : resend(entry);
      }
      return undefined;
    },
  };
}

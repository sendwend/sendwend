import {
  type MessageContentView,
  type MessageDetail,
  type MessageLogEntry,
  type MessageLogPage,
  type MessageLogQuery,
  type MessageLogStatus,
  type Person,
  type TimelineItem,
  parseMessageLogChannel,
  parseMessageLogStatus,
  searchWords,
} from '@sendwend/studio/config';
import type { WorkflowIR } from 'sendwend';
import { registryPushRenderer } from 'sendwend/push';
import { registryRenderer } from 'sendwend/react-email';
import { templates } from './templates';

/**
 * The Messages page's stand-in: every message item of every demo person's timeline, as copies
 * with ids, recipients and (for the last 30 days, as `messages.contentRetentionDays` keeps it)
 * what they said — the real templates rendered with their preview props.
 */

const RETENTION_MS = 30 * 86_400_000;

const hash = (seed: string) => {
  let value = 0;
  for (let i = 0; i < seed.length; i++) value = (value * 31 + seed.charCodeAt(i)) >>> 0;
  return value;
};

/** A UUID v7 for the copy, from the time it was sent: ordering by id orders by time. */
export function demoMessageId(personId: string, item: { at: string; template: string }): string {
  const ms = Date.parse(item.at).toString(16).padStart(12, '0');
  const tail = hash(`${personId}:${item.template}:${item.at}`).toString(16).padStart(8, '0');
  const more = hash(`${tail}:${personId}`).toString(16).padStart(8, '0');
  return `${ms.slice(0, 8)}-${ms.slice(8, 12)}-7${tail.slice(0, 3)}-8${tail.slice(3, 6)}-${tail.slice(6, 8)}${more.slice(0, 8)}00`;
}

interface Copy extends MessageLogEntry {
  topic: string | null;
}

const STATUS_OF: Record<string, MessageLogStatus> = {
  delivered: 'delivered',
  bounced: 'undelivered',
};

/** Every copy, newest first, built once from the timelines. */
export function demoMessages(
  people: readonly Person[],
  timelineFor: (id: string) => TimelineItem[],
  workflows: readonly WorkflowIR[]
) {
  let built: Copy[] | undefined;
  const names = new Map(workflows.map((ir) => [ir.id, ir.meta?.name ?? ir.id]));
  const emailTemplates = templates.email as Record<string, { id: string; topic: string | null }>;
  const pushTemplates = templates.push as Record<string, { id: string; topic: string | null }>;
  const topicOf = (channel: string, template: string) =>
    Object.values(channel === 'email' ? emailTemplates : pushTemplates).find(
      (entry) => entry.id === template
    )?.topic ?? null;

  const all = (): Copy[] => {
    if (built !== undefined) return built;
    const copies: Copy[] = [];
    for (const person of people) {
      const items = timelineFor(person.id);
      for (const [index, item] of items.entries()) {
        if (item.kind !== 'message') continue;
        const push = item.channel !== 'email';
        /* What came after it in time (earlier in the newest-first list) about the same template. */
        const after = items.slice(Math.max(0, index - 4), index);
        const opened = after.find(
          (next) => next.kind === 'opened' && next.template === item.template
        );
        const clicked = after.find(
          (next) => next.kind === 'clicked' && next.template === item.template
        );
        const fresh = Date.now() - Date.parse(item.at) < RETENTION_MS;
        const name = typeof person.properties?.name === 'string' ? person.properties.name : null;
        copies.push({
          id: item.messageId ?? demoMessageId(person.id, item),
          at: item.at,
          workflow: item.workflow,
          workflowName: names.get(item.workflow) ?? item.workflow,
          template: item.template,
          channel: push ? 'push_ios' : 'email',
          nodeId: item.nodeId,
          person: person.id,
          personName: name,
          recipient: fresh
            ? push
              ? `apns:${hash(person.id).toString(16)}${hash(`${person.id}:d`).toString(16)}`
              : (person.email ?? null)
            : null,
          title: null,
          status:
            clicked !== undefined
              ? 'clicked'
              : opened !== undefined
                ? 'human_opened'
                : /* Apple Mail's privacy proxy fetches the pixel on delivery: about one email in six. */
                  !push &&
                    item.status === 'delivered' &&
                    hash(`${person.id}:${item.at}:mpp`) % 6 === 0
                  ? 'machine_opened'
                  : (STATUS_OF[item.status] ?? 'sent'),
          reason: item.reason,
          openedAt: opened?.at ?? null,
          clickedAt: clicked?.at ?? null,
          hasContent: fresh && (push || person.email !== undefined),
          topic: topicOf(push ? 'push' : 'email', item.template),
        });
      }
    }
    built = copies.sort((a, b) => b.id.localeCompare(a.id));
    return built;
  };

  /* Rendered once per template: the demo's copies say what its preview says. */
  const renderEmail = registryRenderer(templates.email);
  const renderPush = registryPushRenderer(templates.push);
  const rendered = new Map<string, Promise<MessageContentView | null>>();
  const contentOf = (copy: Copy): Promise<MessageContentView | null> => {
    const key = `${copy.channel}:${copy.template}`;
    let content = rendered.get(key);
    if (content === undefined) {
      const registry = (copy.channel === 'email' ? templates.email : templates.push) as Record<
        string,
        { id: string; preview: Record<string, string | number | boolean | undefined> }
      >;
      const template = Object.values(registry).find((entry) => entry.id === copy.template);
      content =
        template === undefined
          ? Promise.resolve(null)
          : copy.channel === 'email'
            ? renderEmail(copy.template, template.preview).then((email): MessageContentView => ({
                channel: 'email',
                from: typeof email.from === 'string' ? email.from : email.from.email,
                subject: email.subject,
                html: email.html,
              }))
            : renderPush(copy.template, template.preview).then((push): MessageContentView => ({
                channel: 'push',
                title: push.title,
                body: push.body,
                ...(push.url === undefined ? {} : { url: push.url }),
              }));
      rendered.set(key, content);
    }
    return content;
  };
  const titled = async (copy: Copy): Promise<MessageLogEntry> => {
    const { topic: _topic, ...entry } = copy;
    if (!copy.hasContent) return entry;
    const content = await contentOf(copy).catch(() => null);
    const title =
      content === null ? null : content.channel === 'email' ? content.subject : content.title;
    return { ...entry, title };
  };

  return {
    async messageLog({ limit, offset, search, channel, status }: MessageLogQuery) {
      const words = searchWords(search).map((word) => word.toLowerCase());
      const wantedChannel = parseMessageLogChannel(channel);
      const wantedStatus = parseMessageLogStatus(status);
      const copies = all();
      const entries = await Promise.all(copies.map(titled));
      /* What a search reads, as the Postgres source does: every word must match one of these. */
      const haystacks = await Promise.all(
        copies.map(async (copy, index) => {
          const entry = entries[index];
          const content = copy.hasContent ? await contentOf(copy).catch(() => null) : null;
          return [
            entry.recipient,
            entry.person,
            entry.personName,
            entry.template,
            entry.title,
            entry.workflow,
            entry.workflowName,
            entry.id,
            content?.channel === 'push' ? content.body : null,
          ]
            .filter((text): text is string => text !== null)
            .map((text) => text.toLowerCase());
        })
      );
      const matches = entries.filter(
        (entry, index) =>
          (wantedChannel === undefined ||
            (wantedChannel === 'email' ? entry.channel === 'email' : entry.channel !== 'email')) &&
          (wantedStatus === undefined || entry.status === wantedStatus) &&
          words.every((word) => haystacks[index].some((text) => text.includes(word)))
      );
      const page: MessageLogPage = {
        total: matches.length,
        messages: matches.slice(offset, offset + limit),
      };
      return page;
    },
    async message(id: string): Promise<MessageDetail | null> {
      const copy = all().find((entry) => entry.id === id);
      if (copy === undefined) return null;
      const entry = await titled(copy);
      return {
        ...entry,
        deliveredAt: copy.status === 'delivered' ? copy.at : null,
        providerMessageId:
          copy.status === 'delivered'
            ? `0100019${hash(copy.id).toString(16)}-${hash(`${copy.id}:p`).toString(16)}-000000`
            : null,
        topic: copy.topic,
        unsubscribedAt: null,
        content: copy.hasContent ? await contentOf(copy).catch(() => null) : null,
      };
    },
  };
}

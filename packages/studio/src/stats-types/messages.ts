/* The message log: its rows, filters and search. */

/* -------------------------------- Messages -------------------------------- */

/**
 * Where a copy got to, its furthest step: `clicked` (a person clicked a link), `human_opened` (a
 * person opened it), `machine_opened` (only a machine touched it: Apple's privacy proxy fetching
 * the pixel on delivery, a security scanner following links), `delivered` (the transport took it),
 * `sent` (the transport has not answered yet, or was never asked to say), `undelivered` (it settled
 * without delivering: a bounce, a dead token) or `skipped` (the step reached the person and sent
 * nothing: no device, opted out). Who opened or clicked is the engine's verdict when it recorded
 * the open (`message_open.machine`).
 */
export type MessageLogStatus =
  | 'clicked'
  | 'human_opened'
  | 'machine_opened'
  | 'delivered'
  | 'sent'
  | 'undelivered'
  | 'skipped';

export const MESSAGE_LOG_STATUSES = [
  'clicked',
  'human_opened',
  'machine_opened',
  'delivered',
  'sent',
  'undelivered',
  'skipped',
] as const satisfies readonly MessageLogStatus[];

/** The channels the Messages page tells apart: a push is one, whatever device it went to. */
export type MessageLogChannel = 'email' | 'push';

/** A Messages page query: a page, optionally narrowed by text, channel and status. */
export interface MessageLogQuery {
  limit: number;
  offset: number;
  /**
   * Matches the recipient (an address or a device), the person's user id, the template, and the
   * subject or title of a copy whose content is kept.
   */
  search?: string;
  channel?: MessageLogChannel;
  status?: MessageLogStatus;
}

/** One copy as the Messages page lists it. */
export interface MessageLogEntry {
  /** The copy's id (`message.id`, a UUID v7). */
  id: string;
  /** ISO time it was sent. */
  at: string;
  workflow: string;
  /** The workflow's display name. */
  workflowName: string;
  template: string;
  /** Where it landed: `email`, `push_ios`, `push_android`, `push_web`, or `push` for a skip. */
  channel: string;
  nodeId: string;
  /** The person's user id; a visitor nobody signed in as is shown by their subject id. */
  person: string;
  /** Their name, when the profile has one. */
  personName: string | null;
  /** Where it went (an email address, a device), when its content is kept. */
  recipient: string | null;
  /** The email's subject or the push's title, when its content is kept. */
  title: string | null;
  status: MessageLogStatus;
  /** Why it was not delivered, or skipped. */
  reason: string | null;
  /** First open and click a person made (a machine's are left out); null when none. */
  openedAt: string | null;
  clickedAt: string | null;
  /** Whether what it said is kept (`message_content`): not for a sensitive template, nor once retention ran out. */
  hasContent: boolean;
}

/** One page of copies, plus how many match the query. */
export interface MessageLogPage {
  messages: MessageLogEntry[];
  total: number;
}

/** What one copy said, as the engine kept it (`message_content`). */
export type MessageContentView =
  | {
      channel: 'email';
      from: string;
      replyTo?: string;
      subject: string;
      /** As rendered, before tracking: no pixel, no tracked links. */
      html: string;
    }
  | { channel: 'push'; title: string; body: string; image?: string; url?: string };

/** One copy on its own page: the list's row, what became of it, and what it said. */
export interface MessageDetail extends MessageLogEntry {
  deliveredAt: string | null;
  /** The provider's id for it (SES MessageId, APNs apns-id, FCM message name). */
  providerMessageId: string | null;
  /** The email's or push's subscription topic; null for a transactional one. */
  topic: string | null;
  unsubscribedAt: string | null;
  content: MessageContentView | null;
}

/**
 * The words of a Messages search, each of which a copy must match somewhere: split on spaces,
 * repeats dropped, at most eight (a pasted paragraph is not a search).
 */
export function searchWords(search: string | undefined): string[] {
  return [
    ...new Set(
      (search ?? '')
        .trim()
        .split(/\s+/)
        .filter((word) => word !== '')
    ),
  ].slice(0, 8);
}

/** The Messages page's status filter as it arrives (JSON over HTTP): one of the statuses, or none. */
export function parseMessageLogStatus(value: unknown): MessageLogStatus | undefined {
  if (value === undefined || value === null || value === 'all') return undefined;
  if ((MESSAGE_LOG_STATUSES as readonly unknown[]).includes(value)) {
    return value as MessageLogStatus;
  }
  throw new Error(
    `status must be one of ${MESSAGE_LOG_STATUSES.join(', ')} or 'all', not ${JSON.stringify(value)}`
  );
}

/** The Messages page's channel filter as it arrives: `email`, `push`, or none. */
export function parseMessageLogChannel(value: unknown): MessageLogChannel | undefined {
  if (value === undefined || value === null || value === 'all') return undefined;
  if (value === 'email' || value === 'push') return value;
  throw new Error(`channel must be email, push or 'all', not ${JSON.stringify(value)}`);
}

/** What a list page searches: each has its definitions in the database once deployed. */
export type SearchKind = 'workflows' | 'segments' | 'templates';

/** A search over deployed definitions. */
export interface SearchAnswer {
  /** Ids whose text contains what was typed. */
  matched: string[];
  /** The texts searched, per id; the Studio matches any other text it shows itself. */
  searched: Record<string, string[]>;
}

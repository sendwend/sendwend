import type { MessageContent } from '../engine/ports';
import { SubjectMergedError, UserErasedError } from './erasure';
import type {
  ClickContext,
  EmailFeedback,
  Engagement,
  JourneyReporting,
  MessageOutcome,
  MessageRecord,
  MessageSummary,
  TrackedLink,
} from './index';
import { type SqlClientLike, uuidv7 } from './sql';
import type { TableKey } from './tables';
import { beginReadCommitted, lockUser, lockUserTransaction } from './user-lock';

/**
 * Epoch milliseconds → timestamptz, and back: numbers in and out, whatever the driver maps (a
 * driver may hand a double or a bigint count back as a string).
 */
const TS = (param: string) => `to_timestamp(${param}::double precision / 1000)`;
const MS = (column: string) => `(extract(epoch from ${column}) * 1000)::double precision`;

/** Internal rollback sentinel when a sign-in merge moved a message before its owner lock was taken. */
class OwnerChangedError extends Error {}

/**
 * Journey reporting on the engine's Postgres schema (tables.ts: instance, message,
 * message_link, message_open, message_click, segment_member, segment_snapshot). Every timestamp
 * is written here, never defaulted, and every write is idempotent: the engine reports again when
 * a step is retried.
 *
 * The instance and message rows are written like the store's rows about a user (postgres.ts,
 * user-lock.ts): in a transaction holding the user's advisory lock, conditional on the user's
 * erasure tombstone (`INSERT ... SELECT ... WHERE NOT EXISTS`). A notification arriving after
 * the user was erased — a late start, node or finish — is a no-op, never an upsert that puts
 * the instance back; a copy to be recorded for them is refused (`UserErasedError`, not
 * retryable) so it is never sent.
 *
 * Links, opens, clicks and device deliveries know only the copy's id. Their transaction is
 * pinned to READ COMMITTED first, looks the copy's owner up without a row lock, takes the
 * owner's user lock, then re-checks that the copy still exists and the owner has no tombstone
 * — a copy deleted while waiting is a no-op, nothing is recorded under a stale owner — and only
 * then locks the copy's row (where the path locks it) and writes. User lock before row lock,
 * always: the erasure deletes under the user lock, so the two never wait on each other in
 * opposite orders. The unsubscribe is the compliance exception: its suppression is written
 * whatever the user's state, under the same lock order for consistency.
 */
export class PostgresReporting implements JourneyReporting {
  constructor(
    private readonly sql: SqlClientLike,
    private readonly t: Record<TableKey, string>,
    private readonly schema: string
  ) {}

  /**
   * The condition every row about a user carries: no erasure tombstone for `$user`, and not
   * merged into a user since the runner read its owner (the row would belong to nobody).
   */
  private notErased(user: string): string {
    return `WHERE NOT EXISTS (SELECT 1 FROM ${this.t.erasure} WHERE subject_id = ${user})
      AND NOT EXISTS (SELECT 1 FROM ${this.t.subject} WHERE id = ${user} AND kind = 'merged')`;
  }

  /**
   * A write about an instance's owner, under the owner's lock. The runner read the owner a moment
   * ago; a sign-in merge since then refuses the write (`notErased`), and it is made again under
   * the owner the ledger names now. `write` answers whether it wrote; when it did not and the
   * subject was not merged, it had another reason (a duplicate, a tombstone) and that stands.
   */
  private async asOwner<T>(
    instanceId: string,
    subject: string,
    write: (tx: SqlClientLike, subject: string) => Promise<{ written: boolean; value: T }>
  ): Promise<T> {
    let owner = subject;
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await this.sql.transaction(async (tx) => {
        await lockUserTransaction(tx, this.schema, owner);
        const result = await write(tx, owner);
        if (result.written) return result;
        const merged = await tx.query(
          `SELECT 1 AS x FROM ${this.t.subject} WHERE id = $1 AND kind = 'merged'`,
          [owner]
        );
        return merged.length > 0 ? undefined : result;
      });
      if (outcome !== undefined) return outcome.value;
      const now = await this.sql.query<{ subject_id: string }>(
        `SELECT subject_id FROM ${this.t.entry} WHERE instance_id = $1`,
        [instanceId]
      );
      // No entry: the merge dropped this instance (the user was already in the workflow)
      const next = now.at(0)?.subject_id;
      if (next === undefined || next === owner) break;
      owner = next;
    }
    throw new SubjectMergedError(subject);
  }

  /** Internal sentinel: a concurrent sign-in merge moved the message to a new owner before we locked it. */
  private async withOwnerRetry<T>(fn: (tx: SqlClientLike) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.sql.transaction(fn);
      } catch (error) {
        if (error instanceof OwnerChangedError && attempt === 0) continue;
        throw error;
      }
    }
    throw new Error('unreachable');
  }

  /**
   * The message-id paths' opening: READ COMMITTED, the copy's owner without a row lock, the
   * owner's user lock, then the copy re-read under it — present and its owner without a
   * tombstone, or `undefined` (the copy went, or its owner is being erased: nothing to record).
   * If a sign-in merge moved the copy to a signed-in user before the lock was acquired, throws
   * `OwnerChangedError` so `withOwnerRetry` rolls back (releasing the old lock cleanly without
   * deadlock) and retries once under the new owner's lock.
   * `forUpdate` locks the copy's row on that re-read, after the user lock.
   */
  private async lockMessage(
    tx: SqlClientLike,
    messageId: string,
    forUpdate = false
  ): Promise<{ subject: string; deliveredAt: number; channel: string } | undefined> {
    await beginReadCommitted(tx);
    const owners = await tx.query<{ subject_id: string }>(
      `SELECT subject_id FROM ${this.t.message} WHERE id = $1`,
      [messageId]
    );
    const owner = owners.at(0);
    if (owner === undefined) return undefined;
    await lockUser(tx, this.schema, owner.subject_id);
    const rows = await tx.query<{
      subject_id: string;
      delivered_at: number | string;
      channel: string;
    }>(
      `SELECT subject_id, channel, ${MS('coalesce(delivered_at, sent_at)')} AS delivered_at
       FROM ${this.t.message} WHERE id = $1
         AND NOT EXISTS (SELECT 1 FROM ${this.t.erasure} WHERE subject_id = ${this.t.message}.subject_id)
       ${forUpdate ? 'FOR UPDATE' : ''}`,
      [messageId]
    );
    const row = rows.at(0);
    if (row === undefined) return undefined;
    if (row.subject_id !== owner.subject_id) throw new OwnerChangedError();
    return { subject: row.subject_id, deliveredAt: Number(row.delivered_at), channel: row.channel };
  }

  async instanceStarted(input: {
    workflow: string;
    instanceId: string;
    subject: string;
    at: number;
  }): Promise<void> {
    await this.asOwner(input.instanceId, input.subject, async (tx, subject) => {
      const rows = await tx.query(
        `INSERT INTO ${this.t.instance} (instance_id, workflow, subject_id, entered_at, status)
         SELECT $1, $2, $3, ${TS('$4')}, 'running' ${this.notErased('$3')}
         ON CONFLICT (instance_id) DO NOTHING RETURNING instance_id`,
        [input.instanceId, input.workflow, subject, input.at]
      );
      return { written: rows.length > 0, value: undefined };
    });
  }

  async nodeReached(input: {
    workflow: string;
    instanceId: string;
    subject: string;
    nodeId: string;
    at: number;
  }): Promise<void> {
    await this.asOwner(input.instanceId, input.subject, async (tx, subject) => {
      const rows = await tx.query(
        `INSERT INTO ${this.t.instance} (instance_id, workflow, subject_id, entered_at, node_id, node_at, status)
         SELECT $1, $2, $3, ${TS('$4')}, $5, ${TS('$4')}, 'running' ${this.notErased('$3')}
         ON CONFLICT (instance_id) DO UPDATE SET node_id = EXCLUDED.node_id, node_at = EXCLUDED.node_at
         RETURNING instance_id`,
        [input.instanceId, input.workflow, subject, input.at, input.nodeId]
      );
      return { written: rows.length > 0, value: undefined };
    });
  }

  async instanceFinished(input: {
    workflow: string;
    instanceId: string;
    subject: string;
    status: string;
    at: number;
    convertedAt?: number;
  }): Promise<void> {
    // An upsert: an instance that started before its start was reported still gets its row —
    // unless the user is erased, where a late finish must not put one back
    await this.asOwner(input.instanceId, input.subject, async (tx, subject) => {
      const rows = await tx.query(
        `INSERT INTO ${this.t.instance}
           (instance_id, workflow, subject_id, entered_at, status, finished_at, converted_at)
         SELECT $1, $2, $3, ${TS('$5')}, $4, ${TS('$5')}, ${TS('$6')} ${this.notErased('$3')}
         ON CONFLICT (instance_id) DO UPDATE SET status = EXCLUDED.status,
           finished_at = EXCLUDED.finished_at, converted_at = EXCLUDED.converted_at
         RETURNING instance_id`,
        [
          input.instanceId,
          input.workflow,
          subject,
          input.status,
          input.at,
          input.convertedAt ?? null,
        ]
      );
      return { written: rows.length > 0, value: undefined };
    });
  }

  async recordMessage(message: MessageRecord): Promise<string> {
    // A retried step records the same copy again: the row it already wrote is the one. With a
    // tombstone the statement yields nothing, a retry's row included: the copy is not sent
    const id = await this.asOwner(message.instanceId, message.subject, async (tx, subject) => {
      const rows = await tx.query<{ id: string }>(
        `INSERT INTO ${this.t.message}
           (id, idempotency_key, workflow, instance_id, node_id, template, channel, subject_id, topic, sent_at)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9::text, ${TS('$10')} ${this.notErased('$8')}
         ON CONFLICT (idempotency_key) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
         RETURNING id`,
        [
          uuidv7(message.sentAt),
          message.idempotencyKey,
          message.workflow,
          message.instanceId,
          message.nodeId,
          message.template,
          message.channel,
          subject,
          message.topic,
          message.sentAt,
        ]
      );
      const id = rows.at(0)?.id;
      if (id !== undefined) return { written: true, value: id };
      // Nothing recorded: the tombstone refused it, and the sender must stop here (a merge
      // refusing it is asOwner's to retry)
      const erased = await tx.query(`SELECT 1 AS x FROM ${this.t.erasure} WHERE subject_id = $1`, [
        subject,
      ]);
      if (erased.length > 0) throw new UserErasedError(subject);
      return { written: false, value: '' };
    });
    if (id === '') throw new Error(`message ${message.idempotencyKey} was not recorded`);
    return id;
  }

  async messageSettled(idempotencyKey: string): Promise<boolean> {
    // In a transaction, so Hyperdrive answers from the database: a cached "not settled" would
    // send the copy again, which is the one thing this read exists to prevent
    const rows = await this.sql.transaction((tx) =>
      tx.query(
        `SELECT 1 AS x FROM ${this.t.message} WHERE idempotency_key = $1
           AND (delivered_at IS NOT NULL OR undelivered_reason IS NOT NULL)`,
        [idempotencyKey]
      )
    );
    return rows.length > 0;
  }

  async claimMessage(idempotencyKey: string, at: number): Promise<boolean> {
    // One statement, so two runs of the same step cannot both claim: only the run that finds
    // claimed_at null writes it, and gets a row back. A write, so Hyperdrive runs it on the
    // database — no cache can answer "unclaimed" for a copy a crashed run claimed
    const rows = await this.sql.query(
      `UPDATE ${this.t.message} SET claimed_at = ${TS('$2')}
       WHERE idempotency_key = $1 AND claimed_at IS NULL
       RETURNING 1 AS x`,
      [idempotencyKey, at]
    );
    return rows.length > 0;
  }

  async releaseMessage(idempotencyKey: string): Promise<void> {
    await this.sql.query(
      `UPDATE ${this.t.message} SET claimed_at = NULL
       WHERE idempotency_key = $1 AND delivered_at IS NULL AND undelivered_reason IS NULL`,
      [idempotencyKey]
    );
  }

  async settleMessage(
    idempotencyKey: string,
    result:
      | { delivered: true; providerMessageId?: string | undefined }
      | { delivered: false; reason: string },
    at: number
  ): Promise<void> {
    if (result.delivered) {
      // A delivery is what happened, whenever it is reported: it replaces a guess written while
      // the answer was still out (`unconfirmed`, `no_answer` — a replay overtaking a slow send)
      await this.sql.query(
        `UPDATE ${this.t.message} SET
           delivered_at = coalesce(delivered_at, ${TS('$2')}),
           provider_message_id = coalesce($3, provider_message_id),
           undelivered_reason = CASE
             WHEN undelivered_reason IN ('unconfirmed', 'no_answer') THEN NULL
             ELSE undelivered_reason
           END
         WHERE idempotency_key = $1`,
        [idempotencyKey, at, result.providerMessageId ?? null]
      );
    } else {
      // And is never written over: a copy known to be delivered has no reason not to be
      await this.sql.query(
        `UPDATE ${this.t.message} SET undelivered_reason = $2
         WHERE idempotency_key = $1 AND delivered_at IS NULL`,
        [idempotencyKey, result.reason]
      );
    }
  }

  async messagesByKey(idempotencyKey: string): Promise<MessageOutcome[]> {
    // In a transaction, so Hyperdrive answers from the database (see messageSettled)
    const rows = await this.sql.transaction((tx) =>
      tx.query<{
        id: string;
        idempotency_key: string;
        template: string;
        channel: string;
        claimed_at: number | null;
        delivered_at: number | null;
        undelivered_reason: string | null;
      }>(
        `SELECT id, idempotency_key, template, channel, ${MS('claimed_at')} AS claimed_at,
           ${MS('delivered_at')} AS delivered_at, undelivered_reason
         FROM ${this.t.message}
         WHERE idempotency_key = $1 OR starts_with(idempotency_key, $1 || '#')
         ORDER BY idempotency_key`,
        [idempotencyKey]
      )
    );
    return rows.map((row) => ({
      id: row.id,
      idempotencyKey: row.idempotency_key,
      template: row.template,
      channel: row.channel,
      claimedAt: row.claimed_at ?? undefined,
      deliveredAt: row.delivered_at ?? undefined,
      undeliveredReason: row.undelivered_reason ?? undefined,
    }));
  }

  async recordLinks(messageId: string, links: readonly (string | TrackedLink)[]): Promise<void> {
    if (links.length === 0) return;
    const urls = links.map((link) => (typeof link === 'string' ? link : link.url));
    // Null is a link of the content — what every row from before the column is
    const purposes = links.map((link) =>
      typeof link === 'string' || link.purpose === 'link' ? null : link.purpose
    );
    const values = urls.map((_, i) => `($1, ${i}, $${i + 2}, $${i + 2 + urls.length})`).join(', ');
    await this.withOwnerRetry(async (tx) => {
      // No copy (or one being erased): nothing to record the links under
      if ((await this.lockMessage(tx, messageId)) === undefined) return;
      await tx.query(
        `INSERT INTO ${this.t.messageLink} (message_id, position, url, purpose) VALUES ${values} ON CONFLICT DO NOTHING`,
        [messageId, ...urls, ...purposes]
      );
    });
  }

  async recordContent(messageId: string, content: MessageContent): Promise<void> {
    const clean = storableContent(content);
    const { recipient, ...rest } = clean;
    /* What the Studio lists and searches, in plain columns: reading it out of the JSON would read the whole HTML too. */
    const title = clean.channel === 'email' ? clean.subject : clean.title;
    const body = clean.channel === 'push' ? clean.body : null;
    await this.withOwnerRetry(async (tx) => {
      // No copy (or one being erased): nothing to keep it under
      if ((await this.lockMessage(tx, messageId)) === undefined) return;
      await tx.query(
        `INSERT INTO ${this.t.messageContent} (message_id, recipient, title, body, content)
         VALUES ($1, $2, $3, $4, $5::text::jsonb)
         ON CONFLICT (message_id) DO UPDATE SET recipient = EXCLUDED.recipient,
           title = EXCLUDED.title, body = EXCLUDED.body, content = EXCLUDED.content`,
        [messageId, recipient, title, body, JSON.stringify(rest)]
      );
    });
  }

  async recordOpen(
    messageId: string,
    judge: (message: {
      subject: string;
      deliveredAt: number;
      channel: string;
    }) => Engagement | undefined
  ): Promise<boolean> {
    // In a transaction: read through Hyperdrive, a bare read may come from its cache, from before
    // the copy existed
    return this.withOwnerRetry(async (tx) => {
      const message = await this.lockMessage(tx, messageId);
      if (message === undefined) return false;
      const open = judge(message);
      if (open === undefined) return true;
      await tx.query(
        `INSERT INTO ${this.t.messageOpen}
           (id, message_id, opened_at, machine, reason, user_agent, asn, as_organization, country)
         VALUES ($1, $2, ${TS('$3')}, $4, $5, $6, $7, $8, $9)`,
        [
          uuidv7(open.at),
          messageId,
          open.at,
          open.machine,
          open.reason,
          open.userAgent,
          open.asn,
          open.organization,
          open.country,
        ]
      );
      await tx.query(
        `UPDATE ${this.t.message} SET
           opened_at = coalesce(opened_at, ${TS('$2')}),
           human_opened_at = CASE WHEN $3 THEN human_opened_at ELSE coalesce(human_opened_at, ${TS('$2')}) END
         WHERE id = $1`,
        [messageId, open.at, open.machine]
      );
      return true;
    });
  }

  async recordClick(
    messageId: string,
    position: number,
    at: number,
    windowMs: number,
    judge: (link: ClickContext) => { engagement: Engagement; backdate: boolean }
  ): Promise<{ url: string; engagement: Engagement } | undefined> {
    return this.withOwnerRetry(async (tx) => {
      // The copy's row is the lock (taken after the user lock): concurrent clicks on it are
      // judged one at a time
      const message = await this.lockMessage(tx, messageId, true);
      if (message === undefined) return undefined;
      const links = await tx.query<{
        url: string;
        purpose: string | null;
        link_count: number | string;
      }>(
        `SELECT l.url, l.purpose,
           (SELECT count(*) FROM ${this.t.messageLink} a WHERE a.message_id = l.message_id) AS link_count
         FROM ${this.t.messageLink} l WHERE l.message_id = $1 AND l.position = $2`,
        [messageId, position]
      );
      const link = links.at(0);
      if (link === undefined) return undefined;
      const since = at - windowMs;
      const recent = await tx.query<{ position: number; at: number | string }>(
        `SELECT position, ${MS('clicked_at')} AS at FROM ${this.t.messageClick}
         WHERE message_id = $1 AND clicked_at >= ${TS('$2')} ORDER BY clicked_at`,
        [messageId, since]
      );
      const { engagement: click, backdate } = judge({
        url: link.url,
        deliveredAt: message.deliveredAt,
        linkCount: Number(link.link_count),
        recent: recent.map((row) => ({ position: row.position, at: Number(row.at) })),
      });
      await tx.query(
        `INSERT INTO ${this.t.messageClick}
           (id, message_id, position, url, clicked_at, machine, reason, user_agent, asn, as_organization, country)
         VALUES ($1, $2, $3, $4, ${TS('$5')}, $6, $7, $8, $9, $10, $11)`,
        [
          uuidv7(click.at),
          messageId,
          position,
          link.url,
          click.at,
          click.machine,
          click.reason,
          click.userAgent,
          click.asn,
          click.organization,
          click.country,
        ]
      );
      if (backdate) {
        // A walk across the copy is found on its later clicks: the earlier ones were part of it
        await tx.query(
          `UPDATE ${this.t.messageClick} SET machine = true, reason = $4
           WHERE message_id = $1 AND NOT machine
             AND clicked_at BETWEEN ${TS('$2')} AND ${TS('$3')}`,
          [messageId, since, at, click.reason]
        );
      }
      // First opens and clicks, from the classified rows. Any click implies an open; only one on
      // a link of the content is a click of the copy — following the unsubscribe link is not
      // engagement, though its row is kept (a scanner's walk across the copy includes it)
      await tx.query(
        `UPDATE ${this.t.message} m SET
           clicked_at = CASE WHEN $3 THEN coalesce(m.clicked_at, ${TS('$2')}) ELSE m.clicked_at END,
           opened_at = coalesce(m.opened_at, ${TS('$2')}),
           human_clicked_at = (SELECT min(c.clicked_at) FROM ${this.t.messageClick} c
             JOIN ${this.t.messageLink} l ON l.message_id = c.message_id AND l.position = c.position
             WHERE c.message_id = m.id AND NOT c.machine AND l.purpose IS NULL),
           human_opened_at = (SELECT min(t) FROM (
             SELECT o.opened_at AS t FROM ${this.t.messageOpen} o WHERE o.message_id = m.id AND NOT o.machine
             UNION ALL
             SELECT c.clicked_at FROM ${this.t.messageClick} c WHERE c.message_id = m.id AND NOT c.machine
           ) human)
         WHERE m.id = $1`,
        [messageId, at, link.purpose === null]
      );
      return { url: link.url, engagement: click };
    });
  }

  async recordDeviceDelivered(messageId: string, at: number): Promise<boolean> {
    return this.withOwnerRetry(async (tx) => {
      if ((await this.lockMessage(tx, messageId)) === undefined) return false;
      const rows = await tx.query<{ id: string }>(
        `UPDATE ${this.t.message} SET device_delivered_at = coalesce(device_delivered_at, ${TS('$2')})
         WHERE id = $1 AND channel LIKE 'push%' RETURNING id`,
        [messageId, at]
      );
      return rows.length > 0;
    });
  }

  async lookupMessage(messageId: string): Promise<MessageSummary | undefined> {
    const rows = await this.sql.query<{
      subject_id: string;
      channel: string;
      topic: string | null;
    }>(`SELECT subject_id, channel, topic FROM ${this.t.message} WHERE id = $1`, [messageId]);
    const row = rows.at(0);
    return row === undefined
      ? undefined
      : { subject: row.subject_id, channel: row.channel, topic: row.topic };
  }

  async recordUnsubscribe(
    messageId: string,
    at: number,
    scope: 'topic' | 'all' = 'topic'
  ): Promise<{ subject: string; topic: string | null } | undefined> {
    return this.withOwnerRetry(async (tx) => {
      // The lock order of the other message-id paths (user lock, then the copy's row), so an
      // unsubscribe and an erasure never wait on each other crosswise. Not the tombstone check:
      // an opt-out is recorded whatever the user's state, on the copy as long as it is there
      await beginReadCommitted(tx);
      const owners = await tx.query<{ subject_id: string; topic: string | null }>(
        `SELECT subject_id, topic FROM ${this.t.message} WHERE id = $1 AND channel = 'email'`,
        [messageId]
      );
      const owner = owners.at(0);
      if (owner === undefined) return undefined;
      // A transactional copy carries no unsubscribe link: nothing to record, and the caller
      // answers as for a link that does not exist
      if (owner.topic === null) return { subject: owner.subject_id, topic: null };
      await lockUser(tx, this.schema, owner.subject_id);
      // Verify ownership still holds under the user lock; if a sign-in merge moved it, retry once
      const rows = await tx.query<{ subject_id: string; topic: string | null }>(
        `UPDATE ${this.t.message} SET unsubscribed_at = coalesce(unsubscribed_at, ${TS('$2')})
         WHERE id = $1 AND channel = 'email' AND subject_id = $3 RETURNING subject_id, topic`,
        [messageId, at, owner.subject_id]
      );
      const row = rows.at(0);
      if (row === undefined) {
        const moved = await tx.query<{ subject_id: string }>(
          `SELECT subject_id FROM ${this.t.message} WHERE id = $1 AND channel = 'email'`,
          [messageId]
        );
        if (moved.length > 0 && moved[0].subject_id !== owner.subject_id)
          throw new OwnerChangedError();
        return undefined;
      }
      // The opt-out itself: the copy's topic, or every email (the channel-wide null-topic row)
      await tx.query(
        `INSERT INTO ${this.t.suppression} (subject_id, channel, topic, ts)
         VALUES ($1, 'email', $2::text, ${TS('$3')}) ON CONFLICT DO NOTHING`,
        [row.subject_id, scope === 'all' ? null : row.topic, at]
      );
      return { subject: row.subject_id, topic: row.topic };
    });
  }

  async recordEmailFeedback(feedback: EmailFeedback): Promise<{ subject: string } | undefined> {
    // Found by the provider's id first, in a transaction of its own: the message-id paths'
    // opening must be the first statement of theirs, and Hyperdrive answers a transaction from the
    // database, not from its read cache (a report can follow the send within seconds). Only an
    // email copy carries an email provider's id
    const found = await this.sql.transaction((tx) =>
      tx.query<{ id: string }>(
        `SELECT id FROM ${this.t.message} WHERE provider_message_id = $1 AND channel = 'email'`,
        [feedback.providerMessageId]
      )
    );
    const messageId = found.at(0)?.id;
    if (messageId === undefined) return undefined;
    return this.withOwnerRetry(async (tx) => {
      const copy = await this.lockMessage(tx, messageId, true);
      if (copy === undefined) return undefined;
      await tx.query(
        feedback.kind === 'complaint'
          ? `UPDATE ${this.t.message} SET unsubscribed_at = coalesce(unsubscribed_at, ${TS('$2')}) WHERE id = $1`
          : `UPDATE ${this.t.message} SET undelivered_reason = 'bounced' WHERE id = $1`,
        feedback.kind === 'complaint' ? [messageId, feedback.at] : [messageId]
      );
      // Every email with a topic stops: the channel-wide row, as an unsubscribe from all email writes
      await tx.query(
        `INSERT INTO ${this.t.suppression} (subject_id, channel, topic, ts)
         VALUES ($1, 'email', NULL, ${TS('$2')}) ON CONFLICT DO NOTHING`,
        [copy.subject, feedback.at]
      );
      return { subject: copy.subject };
    });
  }

  async snapshotSegments(at: number): Promise<{ segment: string; size: number }[]> {
    return this.sql.transaction(async (tx) => {
      // Segments no longer deployed take their members with them
      await tx.query(
        `DELETE FROM ${this.t.segmentMember} m
         WHERE NOT EXISTS (SELECT 1 FROM ${this.t.segment} s WHERE s.id = m.segment)`
      );
      const rows = await tx.query<{ segment: string; size: number | string }>(
        `INSERT INTO ${this.t.segmentSnapshot} (segment, taken_at, size)
         SELECT s.id, ${TS('$1')}, (SELECT count(*) FROM ${this.t.segmentMember} m WHERE m.segment = s.id)
         FROM ${this.t.segment} s
         ON CONFLICT DO NOTHING
         RETURNING segment, size`,
        [at]
      );
      return rows
        .map((row) => ({ segment: row.segment, size: Number(row.size) }))
        .sort((a, b) => a.segment.localeCompare(b.segment));
    });
  }
}

/**
 * A copy's content as Postgres will take it: text has no NUL (`text` and `jsonb` refuse one) and
 * no lone surrogate (a title cut through an emoji, which `jsonb` refuses).
 */
export function storableContent(content: MessageContent): MessageContent {
  const clean = (value: string) =>
    value
      .replaceAll('\u0000', '')
      .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
  return Object.fromEntries(
    Object.entries(content).map(([key, value]) => [
      key,
      typeof value === 'string' ? clean(value) : value,
    ])
  ) as unknown as MessageContent;
}

// @vitest-environment node
import { defineConfig } from 'sendwend';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { StatsSource } from '../src/config';
import { postgresStats } from '../src/postgres';
import { type PgliteStats, pgliteStatsDatabase } from './pglite-sql';

/**
 * The Messages page on Postgres: every copy to a person, newest first, with what it said where
 * `message_content` still holds it, searchable by recipient, person and subject.
 */

const NOW = Date.now();

function uuidv7(ms: number): string {
  const time = ms.toString(16).padStart(12, '0');
  const random = crypto.randomUUID().replaceAll('-', '');
  const hex = `${time}7${random.slice(13, 16)}8${random.slice(17, 32)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let db: PgliteStats;
let stats: StatsSource;
const ids: Record<string, string> = {};

/** key, subject, channel, minutes ago, delivered, reason, content */
const COPIES: [
  string,
  string,
  string,
  number,
  boolean,
  string | null,
  { recipient: string; content: Record<string, unknown> } | null,
][] = [
  [
    'welcome',
    's_ada',
    'email',
    30,
    true,
    null,
    {
      recipient: 'ada@example.com',
      content: {
        channel: 'email',
        from: 'hi@acme.test',
        subject: 'Welcome, Ada',
        html: '<p>Hi</p>',
      },
    },
  ],
  [
    'ping',
    's_ada',
    'push_ios',
    20,
    true,
    null,
    { recipient: 'tok-1', content: { channel: 'push', title: 'Come back', body: 'We miss you' } },
  ],
  ['code', 's_bob', 'email', 10, false, 'Bounce', null],
  ['skip', 's_bob', 'push', 5, false, 'no_device', null],
  ['team', 's_bob', 'slack', 1, true, null, null],
];

beforeAll(async () => {
  db = await pgliteStatsDatabase();
  await db.pg.query(
    `insert into workflow.identity (kind, value, subject_id, created_at) values ('user', 'ada', 's_ada', now()), ('user', 'bob', 's_bob', now())`
  );
  await db.pg.query(`insert into workflow.profile (subject_id, props) values
    ('s_ada', '{"name":"Ada Lovelace","email":"ada@example.com"}'), ('s_bob', '{"email":"bob@example.com"}')`);
  for (const [key, subject, channel, ago, delivered, reason, content] of COPIES) {
    const at = NOW - ago * 60_000;
    const id = uuidv7(at);
    ids[key] = id;
    await db.pg.query(
      `insert into workflow.message (id, idempotency_key, workflow, instance_id, node_id, template,
         channel, subject_id, topic, sent_at, delivered_at, device_delivered_at, undelivered_reason)
       values ($1, $2, 'w', 'i', 'n', $3, $4, $5, null, $6, $7, $7, $8)`,
      [id, key, key, channel, subject, new Date(at), delivered ? new Date(at) : null, reason]
    );
    if (content !== null) {
      await db.pg.query(
        `insert into workflow.message_content (message_id, recipient, title, body, content)
         values ($1, $2, $3, $4, $5::text::jsonb)`,
        [
          id,
          content.recipient,
          content.content.subject ?? content.content.title,
          content.content.body ?? null,
          JSON.stringify(content.content),
        ]
      );
    }
  }
  stats = postgresStats({
    connectionString: db.connectionString,
    config: defineConfig({ workflows: [] }),
    timeZone: 'UTC',
  });
}, 60_000);

afterAll(async () => {
  await db.close();
});

describe('messageLog', () => {
  test('every copy to a person, newest first, with its subject or title where it is kept', async () => {
    const page = await stats.messageLog?.({ limit: 10, offset: 0 });
    expect(page?.total).toBe(4);
    expect(
      page?.messages.map(
        ({ template, person, personName, title, recipient, status, hasContent }) => ({
          template,
          person,
          personName,
          title,
          recipient,
          status,
          hasContent,
        })
      )
    ).toEqual([
      {
        template: 'skip',
        person: 'bob',
        personName: null,
        title: null,
        recipient: null,
        status: 'skipped',
        hasContent: false,
      },
      {
        template: 'code',
        person: 'bob',
        personName: null,
        title: null,
        recipient: null,
        status: 'undelivered',
        hasContent: false,
      },
      {
        template: 'ping',
        person: 'ada',
        personName: 'Ada Lovelace',
        title: 'Come back',
        recipient: 'tok-1',
        status: 'delivered',
        hasContent: true,
      },
      {
        template: 'welcome',
        person: 'ada',
        personName: 'Ada Lovelace',
        title: 'Welcome, Ada',
        recipient: 'ada@example.com',
        status: 'delivered',
        hasContent: true,
      },
    ]);
  });

  test('searches the subject, the recipient, the person and their email', async () => {
    const templates = async (search: string) =>
      (await stats.messageLog?.({ limit: 10, offset: 0, search }))?.messages.map((m) => m.template);
    expect(await templates('welcome, a')).toEqual(['welcome']);
    expect(await templates('tok-')).toEqual(['ping']);
    expect(await templates('bob')).toEqual(['skip', 'code']);
    expect(await templates('bob@example')).toEqual(['skip', 'code']);
    expect(await templates('100%')).toEqual([]);
    /* Every word, in any order, anywhere: the subject and the profile here. */
    expect(await templates('ada welcome')).toEqual(['welcome']);
    expect(await templates('welcome bob')).toEqual([]);
    /* A push's body, and a copy's own id. */
    expect(await templates('miss you')).toEqual(['ping']);
    expect(await templates(ids.welcome ?? '')).toEqual(['welcome']);
  });

  test('narrows by channel and status, and pages', async () => {
    const page = (query: object) => stats.messageLog?.({ limit: 10, offset: 0, ...query });
    expect((await page({ channel: 'push' }))?.messages.map((m) => m.template)).toEqual([
      'skip',
      'ping',
    ]);
    expect((await page({ status: 'undelivered' }))?.messages.map((m) => m.template)).toEqual([
      'code',
    ]);
    const second = await stats.messageLog?.({ limit: 1, offset: 1 });
    expect(second).toMatchObject({ total: 4, messages: [{ template: 'code' }] });
    await expect(page({ status: 'lost' })).rejects.toThrow(/status must be one of/);
  });
});

describe('message', () => {
  test('one copy with what it said', async () => {
    const detail = await stats.message?.(ids.welcome ?? '');
    expect(detail).toMatchObject({
      template: 'welcome',
      person: 'ada',
      status: 'delivered',
      topic: null,
      content: {
        channel: 'email',
        from: 'hi@acme.test',
        subject: 'Welcome, Ada',
        html: '<p>Hi</p>',
      },
    });
    expect(detail?.deliveredAt).not.toBeNull();
  });

  test('a copy whose content is not kept, and an id nobody has', async () => {
    expect(await stats.message?.(ids.code ?? '')).toMatchObject({
      content: null,
      hasContent: false,
    });
    expect(await stats.message?.('not-a-uuid')).toBeNull();
    expect(await stats.message?.(uuidv7(1))).toBeNull();
  });
});

describe('who opened it', () => {
  test('a copy names its furthest step, a person ahead of a machine, and filters by it', async () => {
    /* Apple's proxy fetched the welcome email's pixel; a person tapped the push, then clicked. */
    await db.pg.query('update workflow.message set opened_at = sent_at where id = $1', [
      ids.welcome,
    ]);
    await db.pg.query(
      `update workflow.message set opened_at = sent_at, human_opened_at = sent_at,
         clicked_at = sent_at, human_clicked_at = sent_at where id = $1`,
      [ids.ping]
    );
    const statuses = Object.fromEntries(
      ((await stats.messageLog?.({ limit: 10, offset: 0 }))?.messages ?? []).map((m) => [
        m.template,
        m.status,
      ])
    );
    expect(statuses).toEqual({
      skip: 'skipped',
      code: 'undelivered',
      ping: 'clicked',
      welcome: 'machine_opened',
    });
    const only = async (status: string) =>
      (await stats.messageLog?.({ limit: 10, offset: 0, status } as never))?.messages.map(
        (m) => m.template
      );
    expect(await only('machine_opened')).toEqual(['welcome']);
    expect(await only('clicked')).toEqual(['ping']);
    expect(await only('human_opened')).toEqual([]);
    expect(await only('delivered')).toEqual([]);
  });
});

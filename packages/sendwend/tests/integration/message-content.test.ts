import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { OutboundMessage } from '../../src/engine/ports';
import { postgresJsClient } from '../../src/postgres-js';
import { reportingObserver } from '../../src/reporting/observer';
import { PostgresJourneyStore } from '../../src/store/postgres';
import { renderPostgresDdl } from '../../src/store/tables';

/**
 * What a copy said, through postgres.js against a real Postgres. PGlite took a JSON string bound
 * to `$n::jsonb` as the object it spells; postgres.js sends it as a jsonb string, so the content
 * landed as one quoted string and the Studio's list and search found nothing in it. Postgres
 * also refuses a NUL or a lone surrogate in jsonb, which must not stop the send. Same switch as
 * the other integration tests:
 *
 *   WORKFLOW_TEST_DATABASE_URL=postgres://user:pass@localhost:5432/postgres pnpm exec vitest run tests/integration
 */

const url = process.env.WORKFLOW_TEST_DATABASE_URL;
if (url === undefined || url === '') {
  process.stderr.write(
    '[integration] WORKFLOW_TEST_DATABASE_URL unset: the message content tests did not run\n'
  );
}

const message = (key: string, overrides: Partial<OutboundMessage> = {}): OutboundMessage => ({
  workflow: 'welcome',
  instanceId: 'i1',
  nodeId: key,
  channel: 'email',
  template: 'welcome',
  props: {},
  subject: 'u1',
  recipient: 'ada@example.com',
  idempotencyKey: `i1:${key}`,
  topic: null,
  ...overrides,
});

describe.skipIf(url === undefined || url === '')('message content on Postgres', () => {
  const schema = `workflow_t${Math.random().toString(16).slice(2, 10)}`;
  let sql: postgres.Sql;
  let store: PostgresJourneyStore;

  beforeAll(async () => {
    sql = postgres(url as string, {
      max: 1,
      fetch_types: false,
      prepare: true,
      onnotice: () => {},
    });
    await sql.unsafe(renderPostgresDdl(schema));
    store = new PostgresJourneyStore(postgresJsClient(sql), { schema });
  }, 30_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await sql.end({ timeout: 5 });
  });

  const row = async (id: string) =>
    (
      await sql.unsafe<
        { kind: string; subject: string | null; title: string; body: string | null }[]
      >(
        `SELECT jsonb_typeof(content) AS kind, content->>'subject' AS subject, title, body
         FROM "${schema}".message_content WHERE message_id = $1`,
        [id]
      )
    )[0];

  test('an email is kept as an object, its subject in its own column', async () => {
    const observer = reportingObserver(store.reporting, undefined);
    const tracking = await observer.messagePrepared?.(message('n1'));
    await tracking?.commit?.({
      channel: 'email',
      recipient: 'ada@example.com',
      from: 'hello@acme.test',
      subject: 'Welcome, Ada',
      html: '<p>Hi</p>',
    });
    expect(await row(tracking?.messageId ?? '')).toEqual({
      kind: 'object',
      subject: 'Welcome, Ada',
      title: 'Welcome, Ada',
      body: null,
    });
  });

  test('a push keeps its title and body in their columns', async () => {
    const observer = reportingObserver(store.reporting, undefined);
    const tracking = await observer.messagePrepared?.(
      message('n2', {
        channel: 'push',
        device: { token: 'tok', platform: 'ios' },
        recipient: 'tok',
      })
    );
    await tracking?.commit?.({
      channel: 'push',
      recipient: 'tok',
      title: 'XMAS25',
      body: 'Until Boxing Day',
    });
    const id = String(tracking?.data?.message_id);
    expect(await row(id)).toMatchObject({
      kind: 'object',
      title: 'XMAS25',
      body: 'Until Boxing Day',
    });
  });

  test('a NUL or an emoji cut in half is cleaned, not refused', async () => {
    const observer = reportingObserver(store.reporting, undefined);
    const tracking = await observer.messagePrepared?.(message('n3'));
    await tracking?.commit?.({
      channel: 'email',
      recipient: 'ada@example.com',
      from: 'hello@acme.test',
      subject: `Hi\u0000 there ${'🎄'.slice(0, 1)}`,
      html: '<p>Hi</p>',
    });
    expect((await row(tracking?.messageId ?? ''))?.title).toBe('Hi there \uFFFD');
  });
});

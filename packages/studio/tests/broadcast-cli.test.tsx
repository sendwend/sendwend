import { describe, expect, test } from 'vitest';
import { runBroadcast } from '../src/broadcast';

/** `sendwend broadcast ...`: the host's `/broadcasts` routes from the terminal. */

function host(answers: Record<string, { status: number; body: unknown }>) {
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (url, init) => {
    const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    const key = `${init?.method ?? 'GET'} ${new URL(href).pathname}`;
    calls.push(key);
    const answer = answers[key] ?? { status: 404, body: { error: 'not found' } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  return { calls, fetchFn };
}

const run = { at: '2026-12-02T09:00:00.000Z', status: 'scheduled', entered: 0 };

describe('sendwend broadcast', () => {
  test('launch without --confirm prints the audience now and launches nothing', async () => {
    const { calls, fetchFn } = host({
      'POST /broadcasts/news/preview': { status: 200, body: { id: 'news', audience: 1200 } },
    });
    const result = await runBroadcast({
      action: 'launch',
      id: 'news',
      origin: 'https://wf.test',
      fetch: fetchFn,
    });
    expect(result).toEqual({
      failed: true,
      lines: [
        'news would reach 1200 people now; nothing was launched.',
        'Launch it with: sendwend broadcast launch news --confirm 1200',
      ],
    });
    expect(calls).toEqual(['POST /broadcasts/news/preview']);
  });

  test('launch needs a whole --confirm, and says why the host refused one', async () => {
    const { calls, fetchFn } = host({
      'POST /broadcasts/news/launch': {
        status: 409,
        body: {
          error: 'the audience is 5000 now, not the 1200 confirmed',
          code: 'audience_changed',
        },
      },
    });
    const command = { action: 'launch', id: 'news', origin: 'https://wf.test', fetch: fetchFn };
    expect((await runBroadcast({ ...command, confirm: 'many' })).failed).toBe(true);
    expect(calls).toEqual([]);
    expect(await runBroadcast({ ...command, confirm: '1200' })).toEqual({
      failed: true,
      lines: ['news: the audience is 5000 now, not the 1200 confirmed (audience_changed)'],
    });
  });

  test('launch, status and cancel print the run', async () => {
    const { fetchFn } = host({
      'POST /broadcasts/news/launch': { status: 200, body: { id: 'news', audience: 3, run } },
      'GET /broadcasts/news': { status: 200, body: { id: 'news', runs: [run] } },
      'POST /broadcasts/news/cancel': {
        status: 200,
        body: { id: 'news', run: { ...run, status: 'canceled' } },
      },
    });
    const base = { id: 'news', origin: 'https://wf.test', fetch: fetchFn };
    expect(
      (await runBroadcast({ ...base, action: 'launch', confirm: '3', at: run.at })).lines
    ).toEqual(['news: launched for 3 people.', '2026-12-02T09:00:00.000Z  scheduled  0 entered']);
    expect((await runBroadcast({ ...base, action: 'status' })).lines).toEqual([
      '2026-12-02T09:00:00.000Z  scheduled  0 entered',
    ]);
    expect((await runBroadcast({ ...base, action: 'cancel' })).lines[0]).toBe('news: canceled.');
  });

  test('needs the host and an id', async () => {
    expect((await runBroadcast({ action: 'status', id: 'news', origin: undefined })).failed).toBe(
      true
    );
    expect((await runBroadcast({ action: 'status', id: undefined, origin: 'x' })).failed).toBe(
      true
    );
  });
});

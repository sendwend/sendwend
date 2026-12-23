import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { serve } from '../src/host/http';
import { deployBundle, sweepDateTriggers } from '../src/host/ingest';
import {
  type WorkflowBuilder,
  broadcast,
  compileBundle,
  performed,
  segment,
  trigger,
  workflow,
} from '../src/index';
import { makeEnv } from './fake-cloudflare';
import { e, plainEmail } from './fixtures';
import { type PgliteDatabase, pgliteDatabase, truncateAll } from './pglite';

/**
 * `broadcast({ audience })`: deployed, it sends nothing; launched (with the audience the
 * preview gave confirmed), it runs as a date trigger at the launch's time — the sweep fans it
 * out page by page, each person once per launch. One launch at a time; one under way can be
 * cancelled.
 */

let database: PgliteDatabase;
beforeAll(async () => {
  database = await pgliteDatabase();
}, 30_000);
afterAll(async () => {
  await database.close();
});
beforeEach(async () => {
  await truncateAll(database.pg);
  vi.useRealTimers();
});

const at = (time: string) => Date.parse(`${time.replace(' ', 'T')}Z`);
const clock = (time: string) => vi.useFakeTimers({ now: at(time), toFake: ['Date'] });

const purchaser = segment({ id: 'purchaser', condition: performed(e.purchase) });
const update = (reentry: 'concurrent' | 'never' = 'concurrent') =>
  broadcast({ id: 'monthly_update', reentry: { mode: reentry }, audience: purchaser }).email(
    plainEmail('update')
  );
const bundleOf = (w: WorkflowBuilder = update()) =>
  'kind' in w
    ? compileBundle({ broadcasts: [w as ReturnType<typeof update>], segments: [purchaser] })
    : compileBundle({ workflows: [w], segments: [purchaser] });

const buyer = async (userId: string) => {
  await database.store.insertEvent({
    id: `p-${userId}`,
    subject: userId,
    event: 'purchase',
    ts: at('2025-01-01 00:00:00'),
    payload: { value: 10, currency: 'USD' },
  });
};

async function setup(w = update()) {
  const { env, journey } = makeEnv({ ENVIRONMENT: 'development' });
  const store = database.store;
  const bundle = bundleOf(w);
  expect((await deployBundle(env, bundle, store)).unrouted).toEqual([]);
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const response = await serve(
      new Request(`https://worker.test${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }),
      { env, store, host: { bundle: () => bundle } }
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const entered = async () =>
    (
      await database.client.query<{ subject_id: string }>(
        "SELECT subject_id FROM workflow.entry WHERE workflow = 'monthly_update' ORDER BY subject_id"
      )
    ).map((row) => row.subject_id);
  return { env, store, journey, bundle, call, entered };
}

describe('the DSL', () => {
  test('a broadcast carries its filter, and a segment it names must be in the bundle', () => {
    expect(update().toIR().trigger).toEqual({
      type: 'broadcast',
      filter: { type: 'segment', segment: 'purchaser' },
    });
    const all = broadcast({ id: 'all' }).email(plainEmail('hi')).toIR();
    expect(all.trigger).toEqual({ type: 'broadcast' });
    // Each launch reaches everyone again unless it says otherwise
    expect(all.reentry).toEqual({ mode: 'after_exit' });
    expect(() => compileBundle({ broadcasts: [update()], segments: [] })).toThrow(/purchaser/);
  });

  test('broadcasts and workflows each go in their own list', () => {
    expect(() => compileBundle({ workflows: [update()], segments: [purchaser] })).toThrow(
      "broadcast 'monthly_update' is listed under `workflows`: list it under `broadcasts`"
    );
    const dated = workflow({
      id: 'dated',
      reentry: { mode: 'never' },
      trigger: trigger.date('2026-12-05 00:00:00'),
    }).email(plainEmail('hi'));
    expect(() =>
      compileBundle({ broadcasts: [dated as ReturnType<typeof update>], segments: [purchaser] })
    ).toThrow('`broadcasts` takes what broadcast() builds');
  });
});

describe('a broadcast', () => {
  test('deploying it sends nothing, and the sweep finds nothing due', async () => {
    const { env, store, journey, call } = await setup();
    await buyer('a');
    expect((await sweepDateTriggers(env, store)).started).toEqual([]);
    expect(journey.created).toEqual([]);
    expect(await call('GET', '/broadcasts/monthly_update')).toEqual({
      status: 200,
      body: { id: 'monthly_update', runs: [] },
    });
  });

  test('preview counts the audience; a launch confirmed with it sends to each of them once', async () => {
    const { env, store, call, entered } = await setup();
    await buyer('a');
    await buyer('b');
    await store.mergeProfile('c', { email: 'c@example.com' });
    expect(await call('POST', '/broadcasts/monthly_update/preview')).toEqual({
      status: 200,
      body: { id: 'monthly_update', audience: 2 },
    });
    const launched = await call('POST', '/broadcasts/monthly_update/launch', { confirm: 2 });
    expect(launched).toMatchObject({
      status: 200,
      body: { audience: 2, run: { status: 'sending', entered: 0 } },
    });
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a', 'b']);
    // A second sweep starts nobody again
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a', 'b']);
    const status = await call('GET', '/broadcasts/monthly_update');
    expect(status.body.runs).toEqual([
      expect.objectContaining({ status: 'done', entered: 2, finishedAt: expect.any(String) }),
    ]);
  });

  test('refuses a launch whose audience moved more than a tenth from the one confirmed', async () => {
    const { call } = await setup();
    for (const id of ['a', 'b', 'c', 'd', 'e']) await buyer(id);
    expect(await call('POST', '/broadcasts/monthly_update/launch', { confirm: 2 })).toEqual({
      status: 409,
      body: {
        error: 'the audience is 5 now, not the 2 confirmed: preview again',
        code: 'audience_changed',
        audience: 5,
      },
    });
    expect((await call('GET', '/broadcasts/monthly_update')).body.runs).toEqual([]);
  });

  test('a later launch waits for its time, survives a deploy, and can be cancelled', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, bundle, call, entered } = await setup();
    await buyer('a');
    const launched = await call('POST', '/broadcasts/monthly_update/launch', {
      confirm: 1,
      at: '2026-12-02T09:00:00Z',
    });
    expect(launched.body.run).toEqual({
      at: '2026-12-02T09:00:00.000Z',
      status: 'scheduled',
      entered: 0,
    });
    // One launch at a time
    expect(
      (await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 })).body.code
    ).toBe('broadcast_running');
    // A deploy while it is scheduled keeps it
    await deployBundle(env, bundle, store);
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
    clock('2026-12-02 09:01:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
  });

  test('a cancelled launch starts nobody, and the next launch runs', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    await call('POST', '/broadcasts/monthly_update/launch', {
      confirm: 1,
      at: '2026-12-05T00:00:00Z',
    });
    const canceled = await call('POST', '/broadcasts/monthly_update/cancel');
    expect(canceled.body.run).toMatchObject({ status: 'canceled', entered: 0 });
    expect((await call('POST', '/broadcasts/monthly_update/cancel')).body.code).toBe(
      'no_launch_under_way'
    );
    clock('2026-12-06 00:00:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
    expect((await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 })).status).toBe(
      200
    );
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
    const runs = (await call('GET', '/broadcasts/monthly_update')).body.runs as {
      status: string;
    }[];
    expect(runs.map((run) => run.status)).toEqual(['done', 'canceled']);
  });

  test('a person enters again at the next launch unless reentry says never', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, journey } = await setup(update('never'));
    await buyer('a');
    await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 });
    await sweepDateTriggers(env, store);
    expect(journey.created).toHaveLength(1);
    clock('2026-12-02 00:00:00');
    await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 });
    await sweepDateTriggers(env, store);
    expect(journey.created).toHaveLength(1);
  });

  test('a launch is refused when the live route is not the workflow whose audience was counted', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    // A newer deploy is live while this process still serves the older bundle
    const newer = broadcast({ id: 'monthly_update', reentry: { mode: 'concurrent' } }).email(
      plainEmail('update, to everyone')
    );
    await deployBundle(env, bundleOf(newer), store);
    const refused = await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 });
    expect(refused).toMatchObject({ status: 409, body: { code: 'broadcast_changed' } });
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
    expect((await call('GET', '/broadcasts/monthly_update')).body.runs).toEqual([]);
  });

  test('a launch is refused when a segment its filter reads was deployed again', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    // The same workflow, its segment broadened: the workflow's hash alone does not change
    const everyone = segment({ id: 'purchaser', condition: performed(e.sign_up) });
    await deployBundle(env, compileBundle({ broadcasts: [update()], segments: [everyone] }), store);
    const refused = await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 });
    expect(refused).toMatchObject({ status: 409, body: { code: 'broadcast_changed' } });
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
  });

  test('a segment named like an Object property is checked too', async () => {
    clock('2026-12-01 00:00:00');
    const named = (condition: Parameters<typeof segment>[0]['condition']) =>
      segment({ id: 'constructor', condition });
    const sending = (s: ReturnType<typeof named>) =>
      broadcast({ id: 'monthly_update', reentry: { mode: 'concurrent' }, audience: s }).email(
        plainEmail('update')
      );
    const before = named(performed(e.purchase));
    const served = compileBundle({ broadcasts: [sending(before)], segments: [before] });
    const { env } = makeEnv({ ENVIRONMENT: 'development' });
    const store = database.store;
    await deployBundle(env, served, store);
    await buyer('a');
    const after = named(performed(e.sign_up));
    await deployBundle(
      env,
      compileBundle({ broadcasts: [sending(after)], segments: [after] }),
      store
    );
    const response = await serve(
      new Request('https://worker.test/broadcasts/monthly_update/launch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: 1 }),
      }),
      { env, store, host: { bundle: () => served } }
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe('broadcast_changed');
  });

  test("a cancel from an older bundle leaves the date trigger's run that replaced it", async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    // A newer deploy turned the broadcast into a date trigger; this process still serves it as one
    const dated = workflow({
      id: 'monthly_update',
      reentry: { mode: 'concurrent' },
      trigger: trigger.date('2026-12-05 00:00:00', { filter: purchaser }),
    }).email(plainEmail('update'));
    await deployBundle(env, bundleOf(dated), store);
    expect((await call('POST', '/broadcasts/monthly_update/cancel')).body.code).toBe(
      'no_launch_under_way'
    );
    clock('2026-12-05 00:01:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
  });

  test("a date trigger's run left unfinished is not taken as a launch", async () => {
    clock('2026-12-01 00:00:00');
    const { env } = makeEnv({ ENVIRONMENT: 'development' });
    const dated = workflow({
      id: 'monthly_update',
      reentry: { mode: 'concurrent' },
      trigger: trigger.date('2026-12-05 00:00:00', { filter: purchaser }),
    }).email(plainEmail('update'));
    await deployBundle(env, bundleOf(dated), database.store);
    // Turned into a broadcast before its date
    const { store, call, entered } = await setup();
    await buyer('a');
    clock('2026-12-05 00:01:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
    expect((await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 })).status).toBe(
      200
    );
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
  });

  test('a launch time in the past is refused; one a few minutes back means now', async () => {
    clock('2026-12-01 12:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    // A mistyped year must not send to the whole audience at once
    expect(
      await call('POST', '/broadcasts/monthly_update/launch', {
        confirm: 1,
        at: '2025-12-02T09:00:00Z',
      })
    ).toEqual({
      status: 400,
      body: {
        error: 'at is in the past: leave it out to launch now, or name a time ahead',
        code: 'invalid_request',
      },
    });
    expect((await call('GET', '/broadcasts/monthly_update')).body.runs).toEqual([]);
    // The caller's clock a little behind
    const launched = await call('POST', '/broadcasts/monthly_update/launch', {
      confirm: 1,
      at: '2026-12-01T11:58:00Z',
    });
    expect(launched.body.run).toMatchObject({ at: '2026-12-01T12:00:00.000Z', status: 'sending' });
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
  });

  test('a deploy that changes the audience ends the launch under way; one that does not keeps it', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    await call('POST', '/broadcasts/monthly_update/launch', {
      confirm: 1,
      at: '2026-12-02T09:00:00Z',
    });
    // Its content changed, its audience did not: the launch stays
    const reworded = broadcast({
      id: 'monthly_update',
      reentry: { mode: 'concurrent' },
      audience: purchaser,
    }).email(plainEmail('update, reworded'));
    await deployBundle(env, bundleOf(reworded), store);
    expect(
      ((await call('GET', '/broadcasts/monthly_update')).body.runs as { status: string }[]).map(
        (run) => run.status
      )
    ).toEqual(['scheduled']);
    // The segment it reads, broadened: the confirmed count is no longer the audience
    const everyone = segment({ id: 'purchaser', condition: performed(e.sign_up) });
    await deployBundle(env, compileBundle({ broadcasts: [reworded], segments: [everyone] }), store);
    clock('2026-12-02 09:01:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
    const runs = (await call('GET', '/broadcasts/monthly_update')).body.runs as {
      status: string;
    }[];
    expect(runs).toEqual([expect.objectContaining({ status: 'canceled', canceledBy: 'deploy' })]);
  });

  test('a deploy that changes the filter ends the launch under way', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 });
    // To everyone now, mid-launch: nobody of the new audience is sent to
    const toAll = broadcast({ id: 'monthly_update', reentry: { mode: 'concurrent' } }).email(
      plainEmail('update')
    );
    await deployBundle(env, bundleOf(toAll), store);
    await store.mergeProfile('b', { email: 'b@example.com' });
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
  });

  test('a launch already sending ends too when a deploy changes its audience', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 });
    await sweepDateTriggers(env, store);
    // Mid-launch: a page went out, more are to come
    await database.client.query(
      `UPDATE workflow.date_run SET finished_at = NULL, cursor = 'a' WHERE workflow = 'monthly_update'`
    );
    const everyone = segment({ id: 'purchaser', condition: performed(e.sign_up) });
    await deployBundle(env, compileBundle({ broadcasts: [update()], segments: [everyone] }), store);
    await store.insertEvent({
      id: 's-b',
      subject: 'b',
      event: 'sign_up',
      ts: at('2026-12-01 00:00:00'),
      payload: {},
    });
    // The widened audience gets nothing nobody confirmed
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
    expect((await call('GET', '/broadcasts/monthly_update')).body.runs).toEqual([
      expect.objectContaining({ status: 'canceled', canceledBy: 'deploy', entered: 1 }),
    ]);
  });

  test('a canceled launch whose first page had started someone is not launched again at its time', async () => {
    clock('2026-12-01 00:00:00');
    const { bundle, call } = await setup();
    await buyer('a');
    const body = { confirm: 1, at: '2026-12-05T00:00:00Z' };
    await call('POST', '/broadcasts/monthly_update/launch', body);
    await call('POST', '/broadcasts/monthly_update/cancel');
    // A page started 'a' as the cancel landed, before its count was written
    await database.client.query(
      `INSERT INTO workflow.entry (workflow, subject_id, instance_id, occurrence, hash, status, ts, claimed_at)
       VALUES ('monthly_update', 'a', 'i-a', $1, $2, 'running', now(), now())`,
      [`$date:${at('2026-12-05 00:00:00')}`, bundle.workflows[0]?.contentHash ?? '']
    );
    expect((await call('POST', '/broadcasts/monthly_update/launch', body)).body.code).toBe(
      'launch_time_taken'
    );
  });

  test('a page that ends after its run was canceled still counts whom it started', async () => {
    clock('2026-12-01 00:00:00');
    const { store, call } = await setup();
    await call('POST', '/broadcasts/monthly_update/launch', { confirm: 0 });
    const [run] = await store.broadcastRuns('monthly_update');
    await call('POST', '/broadcasts/monthly_update/cancel');
    await store.advanceDateRun(
      { workflow: 'monthly_update', at: run?.at ?? 0 },
      { after: 'z', entered: 2, finished: true, now: Date.now() }
    );
    expect((await call('GET', '/broadcasts/monthly_update')).body.runs).toEqual([
      expect.objectContaining({ status: 'canceled', entered: 2 }),
    ]);
  });

  test('a cancelled launch time can be launched again; one that sent cannot', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, bundle, call, entered } = await setup();
    await buyer('a');
    const body = { confirm: 1, at: '2026-12-05T00:00:00Z' };
    await call('POST', '/broadcasts/monthly_update/launch', body);
    await call('POST', '/broadcasts/monthly_update/cancel');
    // It started nobody: the same time is launched again
    expect((await call('POST', '/broadcasts/monthly_update/launch', body)).body.run).toMatchObject({
      status: 'scheduled',
    });
    clock('2026-12-05 00:01:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
    // That one sent: its time stays its own
    const [run] = await store.broadcastRuns('monthly_update');
    const route = bundle.workflows[0];
    expect(
      await store.launchBroadcast(
        'monthly_update',
        {
          hash: route?.contentHash ?? '',
          segments: { purchaser: bundle.segments[0]?.contentHash ?? '' },
        },
        run?.at ?? 0
      )
    ).toBe('taken');
  });

  test('stopping a broadcast ends its launch, shown as ended by a deploy', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    await call('POST', '/broadcasts/monthly_update/launch', {
      confirm: 1,
      at: '2026-12-05T00:00:00Z',
    });
    const stopped = broadcast({
      id: 'monthly_update',
      reentry: { mode: 'concurrent' },
      audience: purchaser,
      status: 'stopped',
    }).email(plainEmail('update'));
    await deployBundle(env, bundleOf(stopped), store);
    // Running again later does not pick the old launch back up
    await deployBundle(env, bundleOf(), store);
    clock('2026-12-05 00:01:00');
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual([]);
    expect((await call('GET', '/broadcasts/monthly_update')).body.runs).toEqual([
      expect.objectContaining({ status: 'canceled', canceledBy: 'deploy' }),
    ]);
  });

  test('an open run the route does not point at does not block a launch', async () => {
    clock('2026-12-01 00:00:00');
    const { env, store, call, entered } = await setup();
    await buyer('a');
    // Left open by an earlier state of the workflow, and pointed at by no route
    await database.client.query(
      `INSERT INTO workflow.date_run (workflow, at, cursor, entered, finished_at, skipped)
       VALUES ('monthly_update', to_timestamp(1700000000), NULL, 0, NULL, NULL)`
    );
    expect((await call('POST', '/broadcasts/monthly_update/launch', { confirm: 1 })).status).toBe(
      200
    );
    await sweepDateTriggers(env, store);
    expect(await entered()).toEqual(['a']);
    const open = await database.client.query(
      `SELECT 1 FROM workflow.date_run WHERE workflow = 'monthly_update' AND finished_at IS NULL`
    );
    expect(open).toEqual([]);
  });

  test('the store counts the audience in one statement, per time zone, as the pages do', async () => {
    for (const id of ['a', 'b', 'c']) await buyer(id);
    await database.store.mergeProfile('a', { time_zone: 'Asia/Singapore' });
    await database.store.mergeProfile('b', { time_zone: 'Not/A_Zone' });
    const { countBroadcastAudience, broadcastAudienceByTimeZone } =
      await import('../src/store/audience');
    const { bundle } = await setup();
    const filter =
      bundle.workflows[0]?.trigger.type === 'broadcast'
        ? bundle.workflows[0].trigger.filter
        : undefined;
    const now = Date.now();
    const counted = await broadcastAudienceByTimeZone(database.store, filter, now);
    expect(counted.audience).toBe(3);
    expect({ ...counted.timeZones }).toEqual({ 'Asia/Singapore': 1, '': 2 });
    // The same as a page at a time
    const paged = await broadcastAudienceByTimeZone(
      { listDateCandidates: (page) => database.store.listDateCandidates(page) },
      filter,
      now
    );
    expect(paged).toEqual(counted);
    expect(await countBroadcastAudience(database.store, filter, now)).toBe(3);
  });

  test('answers 404 for a workflow that is not a broadcast, and checks the launch body', async () => {
    const { call } = await setup();
    expect((await call('POST', '/broadcasts/nope/preview')).body.code).toBe('broadcast_not_found');
    expect((await call('POST', '/broadcasts/monthly_update/launch', {})).body.code).toBe(
      'invalid_request'
    );
    expect(
      (await call('POST', '/broadcasts/monthly_update/launch', { confirm: 0, at: 'soon' })).status
    ).toBe(400);
    expect(
      (await call('POST', '/broadcasts/monthly_update/launch', { confirm: 0, extra: 1 })).body.error
    ).toBe("'extra' is not a field of this request");
  });
});

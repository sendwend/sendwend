import { createElement } from 'react';
import {
  defineConfig,
  defineContract,
  emailTemplate,
  eq,
  performed,
  trigger,
  workflow,
} from 'sendwend';
import { describe, expect, test } from 'vitest';
import * as z from 'zod';
import { groupsOf } from '../src/components/layout';
import { canvasRun, fittingOverrides, walkedCanvasRun } from '../src/components/test-run/model';
import type { StatsSource } from '../src/config';
import {
  findTestPerson,
  parseTestRunRequest,
  runWorkflowTest,
  sampleOf,
} from '../src/server/test-run';

const contract = defineContract({
  events: {
    sign_up: z.looseObject({ method: z.enum(['google', 'email']) }),
    doc_created: z.looseObject({}),
  },
  profile: z.strictObject({
    email: z.string(),
    plan: z.enum(['free', 'pro']),
  }),
  subscriptions: { topics: ['tips'] as const },
});
const e = contract.events;
const u = contract.user;

const tip = emailTemplate({
  id: 'tip',
  topic: 'tips',
  from: 'hi@acme.test',
  title: 'Tip',
  props: z.strictObject({ plan: z.string() }),
  subject: 'A tip',
  preview: { plan: 'free' },
  component: ({ plan }: { plan: string }) => createElement('p', null, plan),
});

const onboarding = workflow({
  id: 'onboarding',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
})
  .waitUntil(performed(e.doc_created), { timeout: '3 days', onTimeout: 'exit' })
  .email(tip, { plan: u.plan });

/* A branch on the profile, so a run says why it went the way it did. */
const routing = workflow({
  id: 'routing',
  reentry: { mode: 'never' },
  trigger: trigger.event(e.sign_up),
}).branch([eq(u.plan, 'pro'), (w) => w.email(tip, { plan: u.plan })], (w) => w.exit());

const config = defineConfig({
  contract,
  workflows: [onboarding, routing],
  templates: { email: { tip } },
  email: { unsubscribeUrl: 'https://acme.test/unsub' },
});

const NOW = Date.UTC(2026, 11, 1, 9);

/*
 * The simulator answers conditions with an in-process PGlite, which boots on the first one:
 * a couple of seconds here, more on a loaded CI runner.
 */
describe('test run', { timeout: 30_000 }, () => {
  test('a made-up person starts from the contract: every required field, an accepted value', () => {
    expect(sampleOf(contract.schemas.profile)).toEqual({ email: 'test@example.com', plan: 'free' });
    expect(sampleOf(contract.schemas.events.sign_up)).toEqual({ method: 'google' });
  });

  test('walks the workflow for a made-up person, and forces the other way', async () => {
    const natural = await runWorkflowTest({
      config,
      request: { workflow: 'onboarding' },
      stats: undefined,
      now: NOW,
    });
    expect(natural.ok && natural.outcome).toEqual({ status: 'exited', reason: '0:timeout' });
    expect(natural.trace.some((entry) => entry.kind === 'message')).toBe(false);

    const forced = await runWorkflowTest({
      config,
      request: { workflow: 'onboarding', profile: { plan: 'pro' }, overrides: { '0': true } },
      stats: undefined,
      now: NOW,
    });
    expect(forced.ok && forced.outcome.status).toBe('completed');
    const message = forced.trace.find((entry) => entry.kind === 'message');
    expect(message?.kind === 'message' && message.message.props).toEqual({ plan: 'pro' });
  });

  test('starts from a real person: their fields the contract takes, their opt-outs', async () => {
    const stats: StatsSource = {
      people: () => ({
        people: [
          {
            id: 'u_1',
            email: 'ada@acme.test',
            properties: { plan: 'pro', nickname: 'ada', email: 'old@acme.test' },
            optedOut: ['tips'],
          },
        ],
        total: 1,
      }),
      timeline: () => [
        {
          kind: 'event',
          at: new Date(NOW - 1000).toISOString(),
          name: 'sign_up',
          payload: { method: 'email' },
        },
      ],
    };
    const result = await runWorkflowTest({
      config,
      request: { workflow: 'onboarding', who: 'ADA@acme.test', overrides: { '0': true } },
      stats,
      now: NOW,
    });
    expect(result.person).toMatchObject({
      id: 'u_1',
      found: true,
      profile: { email: 'ada@acme.test', plan: 'pro' },
      optedOut: ['tips'],
      events: 1,
    });
    expect(result.payload).toEqual({ method: 'email' });
    expect(result.trace).toContainEqual(
      expect.objectContaining({ kind: 'skipped', template: 'tip', reason: 'opted_out' })
    );
  });

  test('a refused payload fails the run with the contract’s issues, not the request', async () => {
    const result = await runWorkflowTest({
      config,
      request: { workflow: 'onboarding', payload: { method: 'fax' } },
      stats: undefined,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.message).toMatch(/method/);
  });

  test('refuses a request it cannot read', () => {
    expect(() => parseTestRunRequest('{}')).toThrow(/workflow/);
    expect(() => parseTestRunRequest('{"workflow":"w","overrides":{"1":[1]}}')).toThrow(
      /overrides/
    );
  });

  test('says why a branch went its way, with the value it saw, even when forced', async () => {
    const run = await runWorkflowTest({
      config,
      request: { workflow: 'routing', profile: { plan: 'free' }, overrides: { '0': 0 } },
      stats: undefined,
      now: NOW,
    });
    const decision = run.trace.find((entry) => entry.kind === 'decision');
    expect(decision).toMatchObject({ nodeId: '0', value: 0, forced: true });
    expect(decision?.kind === 'decision' && decision.explain).toEqual([
      expect.objectContaining({ kind: 'leaf', holds: false, actual: 'free' }),
    ]);
  });

  test('finding a person prepares what the run starts with, without running it', async () => {
    const start = await findTestPerson({
      config,
      request: { workflow: 'onboarding', who: 'nobody@acme.test' },
      stats: undefined,
      now: NOW,
    });
    expect(start).toEqual({
      person: expect.objectContaining({ found: false, email: 'nobody@acme.test' }),
      payload: { method: 'google' },
      event: 'sign_up',
    });
    expect(start.person.profile).toEqual({ email: 'nobody@acme.test', plan: 'free' });
  });
});

describe('test run state', () => {
  const t = ((key: string) => key) as never;
  const routingIR = routing.toIR();

  test('forced choices that no longer fit the workflow are dropped, not moved', () => {
    expect(fittingOverrides(routingIR, { '0': 0, '1': true, '0.c0.0': true, '9': -1 })).toEqual({
      '0': 0,
    });
    expect(fittingOverrides(routingIR, { '0': 3 })).toEqual({});
    expect(fittingOverrides(routingIR, { '0': -1 })).toEqual({ '0': -1 });
  });

  test('the canvas marks the path, forced steps and where a run failed', () => {
    const base = { person: {} as never, payload: {}, startAt: 0 };
    const trace = [
      { kind: 'entered' as const, at: 0 },
      { kind: 'node' as const, nodeId: '0', at: 0 },
      { kind: 'node' as const, nodeId: '0.c0.0', at: 3_600_000 },
    ];
    const ok = canvasRun(
      routingIR,
      { ...base, ok: true, finalNow: 0, outcome: { status: 'completed' }, trace },
      { '0': 0 },
      t
    );
    expect(ok.path).toEqual(['__trigger', '0', '0.c0.0', '__end']);
    expect(ok.marks['0']).toEqual({ label: 'testRun.forced · +0', tone: 'forced' });
    expect(ok.marks['0.c0.0']).toEqual({ label: '✓ +1h', tone: 'done' });

    const failed = canvasRun(
      routingIR,
      { ...base, ok: false, error: { message: 'boom', nodeId: '0.c0.0' }, trace },
      {},
      t
    );
    expect(failed.path.at(-1)).toBe('0.c0.0');
    expect(failed.marks['0.c0.0']?.tone).toBe('failed');
  });

  test('a walk stopped on a branch lights the arm it takes, not yet the card after it', () => {
    const arms = groupsOf(routingIR.flow[0]) ?? [];
    expect(arms.length).toBeGreaterThan(1);
    const walk = (value: number) =>
      walkedCanvasRun(
        routingIR,
        {
          person: {} as never,
          payload: {},
          startAt: 0,
          ok: true,
          finalNow: 0,
          outcome: { status: 'completed' },
          trace: [
            { kind: 'entered', at: 0 },
            { kind: 'decision', nodeId: '0', at: 0, value, forced: false },
            { kind: 'node', nodeId: '0', at: 0 },
          ],
        },
        {},
        1,
        t
      );
    expect(walk(0).next).toEqual({ source: '0', label: arms[0]?.label });
    expect(walk(-1).next).toEqual({ source: '0', label: arms.at(-1)?.label });
    expect(walk(0).path).toEqual(['__trigger']);
  });
});

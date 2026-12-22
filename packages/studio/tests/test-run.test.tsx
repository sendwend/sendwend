import { createElement } from 'react';
import {
  defineConfig,
  defineContract,
  emailTemplate,
  performed,
  trigger,
  workflow,
} from 'sendwend';
import { describe, expect, test } from 'vitest';
import * as z from 'zod';
import type { StatsSource } from '../src/config';
import { parseTestRunRequest, runWorkflowTest, sampleOf } from '../src/server/test-run';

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

const config = defineConfig({
  contract,
  workflows: [onboarding],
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
});

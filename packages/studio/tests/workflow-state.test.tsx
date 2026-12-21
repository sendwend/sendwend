import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import { WorkflowList, workflowState } from '../src/components/workflow-list';
import type { WorkflowReport } from '../src/config';

afterEach(cleanup);

const ir = (id: string, status?: 'draft' | 'stopped') =>
  ({
    irVersion: 1,
    id,
    contentHash: id,
    meta: { name: id },
    ...(status !== undefined ? { status } : {}),
    trigger: { type: 'event', event: 'sign_up' },
    reentry: { mode: 'never' },
    flow: [],
  }) as unknown as Parameters<typeof workflowState>[0];

const report = (id: string, active: number): WorkflowReport => ({
  id,
  entered: 10,
  active,
  completed: 0,
  converted: 0,
});

describe('workflow state', () => {
  test('running unless stopped; stopping while journeys are still in it', () => {
    expect(workflowState(ir('a'), 3)).toBe('running');
    expect(workflowState(ir('b', 'stopped'), 3)).toBe('stopping');
    expect(workflowState(ir('c', 'stopped'), 0)).toBe('stopped');
    expect(workflowState(ir('d', 'draft'), 0)).toBe('draft');
  });

  test('each card carries its state', () => {
    render(
      <WorkflowList
        items={[
          { key: 'live', ir: ir('live') },
          { key: 'draining', ir: ir('draining', 'stopped') },
          { key: 'done', ir: ir('done', 'stopped') },
          { key: 'sketch', ir: ir('sketch', 'draft') },
        ]}
        reports={[report('live', 1), report('draining', 2), report('done', 0), report('sketch', 0)]}
        onOpen={() => {}}
      />
    );
    const card = (name: string) =>
      within(screen.getByRole('heading', { name }).closest('li') as HTMLElement);
    expect(card('live').getByText('Running')).toBeTruthy();
    expect(card('draining').getByText('Stopping')).toBeTruthy();
    expect(card('done').getByText('Stopped')).toBeTruthy();
    expect(card('sketch').getByText('Draft')).toBeTruthy();
  });
});

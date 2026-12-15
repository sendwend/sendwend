import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { Timeline } from '../src/components/timeline';
import type { TimelineItem } from '../src/config';

afterEach(cleanup);

const at = '2026-12-14T09:00:00.000Z';
/** As a source answers: newest first, and an effect above its cause at the same instant. */
const items: TimelineItem[] = [
  { kind: 'converted', at: '2026-12-14T09:30:00.000Z', workflow: 'welcome', name: 'Activation' },
  { kind: 'entered', at, workflow: 'welcome', name: 'Welcome', instanceId: 'i1' },
  { kind: 'event', at, name: 'sign_up', payload: { method: 'google' } },
];
const rows = () => screen.getAllByRole('button').map((row) => row.textContent);

test('oldest first puts a cause before its effect at the same instant', async () => {
  render(<Timeline items={items} />);
  expect(rows()[0]).toContain('Converted in Activation');

  await userEvent.click(screen.getByRole('tab', { name: 'Oldest' }));
  expect(rows()[0]).toContain('sign_up');
  expect(rows()[1]).toContain('Entered Welcome');
});

test('the entry that is open stays the one that is open', async () => {
  render(<Timeline items={items} />);
  await userEvent.click(screen.getByRole('button', { name: /sign_up/ }));

  await userEvent.click(screen.getByRole('tab', { name: 'Oldest' }));
  expect(screen.getByRole('button', { name: /sign_up/ }).getAttribute('aria-expanded')).toBe(
    'true'
  );
  expect(screen.getByRole('button', { name: /Activation/ }).getAttribute('aria-expanded')).toBe(
    'false'
  );
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { emailTemplate, pushTemplate } from 'sendwend';
import { afterEach, expect, test, vi } from 'vitest';
import * as z from 'zod/mini';
import { TemplateCards, type TemplateItem } from '../src/app/template-cards';
import type { ResolvedStudioConfig } from '../src/config';

afterEach(cleanup);

const welcome = emailTemplate({
  id: 'welcome',
  transactional: true,
  from: { email: 'hello@acme.io', name: 'Acme' },
  title: 'Welcome',
  props: z.strictObject({ name: z.string() }),
  subject: 'Welcome aboard',
  preview: { name: 'Ada' },
  component: ({ name }) => <p>{`Hello ${name}`}</p>,
});
const nudge = pushTemplate({
  id: 'nudge',
  transactional: true,
  title: 'Nudge',
  description: 'Sent after a quiet week.',
  props: z.strictObject({}),
  preview: {},
  content: () => ({ title: 'Come back', body: 'Your streak is waiting' }),
});
const config: ResolvedStudioConfig = {
  workflows: {},
  segments: [],
  emails: { welcome },
  pushes: { nudge },
  discords: {},
  slacks: {},
  email: {},
};
const items: TemplateItem[] = [
  {
    key: 'welcome',
    channel: 'email',
    type: 'email',
    registered: true,
    name: 'Welcome',
    found: { channel: 'email', entry: welcome },
  },
  {
    key: 'nudge',
    channel: 'push',
    type: 'push',
    registered: true,
    name: 'Nudge',
    description: 'Sent after a quiet week.',
    found: { channel: 'push', entry: nudge },
  },
  { key: 'gone', channel: 'email', type: 'email', registered: false },
];

test('each card shows its message, says what it is and opens it', async () => {
  const onOpen = vi.fn<(item: TemplateItem) => void>();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TemplateCards items={items} config={config} scheme="light" onOpen={onOpen} />
    </QueryClientProvider>
  );

  // An email with no description says its subject; a push draws its banner
  expect(screen.getByText('Welcome aboard')).toBeDefined();
  expect(screen.getByText('Your streak is waiting')).toBeDefined();
  expect(screen.getByText('Sent after a quiet week.')).toBeDefined();
  // Only a template with nothing registered carries a badge
  expect(screen.getAllByText('no content')).toHaveLength(1);

  await userEvent.click(screen.getByRole('button', { name: 'Nudge' }));
  expect(onOpen).toHaveBeenCalledWith(items[1]);
});

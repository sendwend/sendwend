import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TestSendButton } from '../src/components/test-send';

/* The popover: what it says before a send, and a send that outlives it. */

const json = (body: unknown, status = 200) => Response.json(body, { status });
let status: unknown;
/** Every POST's body, and how to answer the latest. */
let posts: unknown[];
let answer: (response: Response) => void;

beforeEach(() => {
  status = { provider: 'resend' };
  posts = [];
  localStorage.clear();
  vi.spyOn(toast, 'error');
  vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(json(status));
    posts.push(JSON.parse(init.body as string));
    return new Promise<Response>((settle) => {
      answer = settle;
    });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestSendButton templateKey="greeting" props={undefined} />
    </QueryClientProvider>
  );
  return user;
}

const toggle = () => screen.getByRole('button', { name: 'Send test' });

async function startSend(user: ReturnType<typeof open>) {
  await user.click(toggle());
  await screen.findByText(/sent through Resend/);
  await user.type(screen.getByLabelText('Recipient'), 'me@example.com');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(posts).toHaveLength(1));
}

describe('TestSendButton', () => {
  test('sends with the provider it shows', async () => {
    await startSend(open());
    expect(posts).toEqual([{ key: 'greeting', to: 'me@example.com', provider: 'resend' }]);
  });

  test('closed and opened again mid-send, it cannot send a second copy', async () => {
    const user = open();
    await startSend(user);
    await user.keyboard('{Escape}');
    await user.click(toggle());
    expect(await screen.findByRole('button', { name: 'Sending…' })).toHaveProperty(
      'disabled',
      true
    );
  });

  test('a failure shows in the popover, or as a toast once it is closed', async () => {
    const user = open();
    await startSend(user);
    answer(json({ error: 'refused' }, 502));
    await screen.findByText('refused');
    expect(toast.error).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    await user.keyboard('{Escape}');
    answer(json({ error: 'refused again' }, 502));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('refused again'));
  });

  test('when the provider changed, it shows the new one before another send', async () => {
    await startSend(open());
    status = { provider: 'react-email' };
    answer(json({ error: 'the email provider is now react-email' }, 409));
    expect(await screen.findByText('Sent through react.email’s free relay')).toBeDefined();
  });

  test('names a SENDWEND_TEST_TRANSPORT that is not configured', async () => {
    status = { provider: null, wanted: 'resnd' };
    await open().click(toggle());
    expect(
      await screen.findByText('SENDWEND_TEST_TRANSPORT is “resnd”, which is not configured')
    ).toBeDefined();
  });
});

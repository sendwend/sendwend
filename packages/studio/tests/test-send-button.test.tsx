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

function openOn(button: React.ReactNode) {
  const user = userEvent.setup();
  render(<QueryClientProvider client={new QueryClient()}>{button}</QueryClientProvider>);
  return user;
}

function open() {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestSendButton channel="email" templateKey="greeting" props={undefined} />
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

  test('says why there is no provider', async () => {
    status = { provider: null, reason: "SENDWEND_TEST_TRANSPORT is 'resnd'" };
    await open().click(toggle());
    expect(await screen.findByText("SENDWEND_TEST_TRANSPORT is 'resnd'")).toBeDefined();
  });
});

describe('a Slack or Discord template', () => {
  const button = <TestSendButton channel="slack" templateKey="churn" props={{ plan: 'free' }} />;

  test("goes to the template's own webhook, named by its variable, and says who sees it", async () => {
    status = { state: 'ready', variables: ['WEBHOOK_SLACK_CS'], id: 'shown' };
    const user = openOn(button);
    await user.click(toggle());
    expect(await screen.findByText('WEBHOOK_SLACK_CS')).toBeDefined();
    expect(screen.getByText(/everyone in that channel sees it/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(posts).toEqual([{ key: 'churn', own: 'shown', props: { plan: 'free' } }])
    );
  });

  test("asks for a webhook only to replace the template's own, and back", async () => {
    status = { state: 'ready', variables: ['WEBHOOK_SLACK_CS'] };
    const user = openOn(button);
    await user.click(toggle());
    await screen.findByText('WEBHOOK_SLACK_CS');
    expect(screen.queryByLabelText('Slack webhook')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Use another webhook' }));
    /* Left empty it does not fall back to the template's channel. */
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    expect(screen.queryByText('WEBHOOK_SLACK_CS')).toBeNull();
    await user.type(screen.getByLabelText('Slack webhook'), 'https://hooks.slack.com/services/x');

    await user.click(screen.getByRole('button', { name: 'Use the template’s own webhook' }));
    expect(screen.queryByLabelText('Slack webhook')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toEqual([{ key: 'churn', props: { plan: 'free' } }]));
  });

  test('without one, waits for a webhook, which is not stored', async () => {
    status = { state: 'missing', variables: ['WEBHOOK_SLACK_CS'] };
    const user = openOn(button);
    await user.click(toggle());
    await screen.findByText('This template’s webhook is not set');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    const webhook = 'https://hooks.slack.com/services/T/B/x';
    await user.type(screen.getByLabelText('Slack webhook'), webhook);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toMatchObject([{ webhook }]));
    answer(json({ target: 'given' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(localStorage).toHaveLength(0);
  });
});

describe('a push template', () => {
  const push = { title: 'Hi', body: 'Start a doc' };
  const shown = vi.fn<(title: string) => Promise<void>>(() => Promise.resolve());
  const unsubscribe = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true));
  /* An uncompressed P-256 point, as far as its length and first byte go. */
  const point = Uint8Array.from({ length: 65 }, (_, index) => (index === 0 ? 4 : 1));
  const key = Buffer.from(point).toString('base64url');

  beforeEach(() => {
    status = {
      web: { publicKey: key, own: false },
      ios: { missing: [] },
      android: { missing: ['push.fcm'] },
      lookup: 'no_source',
    };
    shown.mockClear();
    unsubscribe.mockClear();
    const subscription = {
      options: { applicationServerKey: point.buffer },
      unsubscribe,
      toJSON: () => ({ endpoint: 'https://push.test/1' }),
    };
    const registration = {
      active: {},
      showNotification: shown,
      pushManager: {
        getSubscription: () => Promise.resolve(subscription),
        subscribe: () => Promise.resolve(subscription),
      },
    };
    vi.stubGlobal('Notification', { requestPermission: () => Promise.resolve('granted') });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register: () => Promise.resolve(registration) },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  const openPush = async () => {
    const user = openOn(
      <TestSendButton channel="push" templateKey="nudge" props={undefined} push={push} />
    );
    await user.click(toggle());
    await screen.findByText(/a VAPID key the studio keeps/);
    return user;
  };

  test('goes to this browser, and is sent again when the push service dropped the subscription', async () => {
    const user = await openPush();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      key: 'nudge',
      platform: 'web',
      token: '{"endpoint":"https://push.test/1"}',
      publicKey: key,
    });
    answer(json({ error: 'not delivered: Gone' }, 410));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(unsubscribe).toHaveBeenCalledOnce();
    answer(json({ platform: 'web' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(shown).not.toHaveBeenCalled();
  });

  test('is shown by the browser itself where no push service is reached, not where one refuses', async () => {
    const user = await openPush();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    answer(json({ error: 'not delivered: Refused403' }, 502));
    await screen.findByText('not delivered: Refused403');
    expect(shown).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    answer(json({ error: 'fetch failed' }, 504));
    await waitFor(() => expect(shown).toHaveBeenCalledWith('Hi', expect.anything()));
  });

  test('a key that is not one is an error, not a push service out of reach', async () => {
    status = { ...(status as object), web: { publicKey: 'mistyped', own: true } };
    const user = openOn(
      <TestSendButton channel="push" templateKey="nudge" props={undefined} push={push} />
    );
    await user.click(toggle());
    await screen.findByText(/the project’s VAPID key/);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('VAPID_PUBLIC_KEY is not a VAPID public key')).toBeDefined();
    expect(shown).not.toHaveBeenCalled();
  });

  test('a phone needs its token, and what the project has not set up is named', async () => {
    const user = await openPush();
    const send = () => screen.getByRole('button', { name: 'Send' });
    await user.click(screen.getByRole('tab', { name: 'Android' }));
    expect(screen.getByText('push.fcm')).toBeDefined();
    await user.type(screen.getByLabelText('Device token'), 'abc');
    expect(send()).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('tab', { name: 'iOS' }));
    expect(send()).toHaveProperty('disabled', true);
    await user.type(screen.getByLabelText('Device token'), 'def');
    await user.click(send());
    await waitFor(() => expect(posts).toEqual([{ key: 'nudge', platform: 'ios', token: 'def' }]));
    /* Its own tab clicked again mid-send leaves the send on its way. */
    await user.click(screen.getByRole('tab', { name: 'iOS' }));
    expect(screen.getByRole('button', { name: 'Sending…' })).toHaveProperty('disabled', true);
  });

  test('a phone is found by its owner, the latest first, and another can be chosen', async () => {
    status = { ...(status as object), lookup: 'ready' };
    const user = await openPush();
    await user.click(screen.getByRole('tab', { name: 'iOS' }));
    const send = () => screen.getByRole('button', { name: 'Send' });
    /* Enter finds them, and does not send. */
    await user.type(screen.getByLabelText('Email or user ID'), 'ada@acme.test{Enter}');
    await waitFor(() => expect(posts).toEqual([{ who: 'ada@acme.test', platform: 'ios' }]));
    answer(
      json([
        {
          id: 'ada',
          name: 'Ada',
          email: 'ada@acme.test',
          devices: [
            { ref: 'r1', ending: 'aaaaaa' },
            { ref: 'r2', ending: 'bbbbbb' },
          ],
        },
      ])
    );
    const first = await screen.findByLabelText(/aaaaaa/);
    expect(first).toHaveProperty('checked', true);
    await user.click(screen.getByLabelText(/bbbbbb/));
    await user.click(send());
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({
      key: 'nudge',
      platform: 'ios',
      who: 'ada@acme.test',
      device: 'r2',
    });
    /* Gone meanwhile: the list is read again, and nothing is sent to what it no longer shows. */
    answer(json({ error: 'no longer registered' }, 409));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts[2]).toEqual({ who: 'ada@acme.test', platform: 'ios' });
    answer(json({ error: 'the database is down' }, 500));
    await screen.findByText('the database is down');
    expect(send()).toHaveProperty('disabled', true);
  });

  test("someone else's name in the field is not sent to the device found before", async () => {
    status = { ...(status as object), lookup: 'ready' };
    localStorage.setItem('sendwend-studio-test-person', 'ada');
    const user = await openPush();
    await user.click(screen.getByRole('tab', { name: 'iOS' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    answer(json([{ id: 'ada', devices: [{ ref: 'r1', ending: 'aaaaaa' }] }]));
    await screen.findByLabelText(/aaaaaa/);
    await user.type(screen.getByLabelText('Email or user ID'), 'm');
    expect(screen.queryByLabelText(/aaaaaa/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: 'Find' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    answer(json([]));
    await screen.findByText('Nobody has this email or user ID');
  });

  test('remembers the person it was sent to, not one looked up meanwhile', async () => {
    status = { ...(status as object), lookup: 'ready' };
    const user = await openPush();
    await user.click(screen.getByRole('tab', { name: 'iOS' }));
    const who = screen.getByLabelText('Email or user ID');
    await user.type(who, 'ada{Enter}');
    await waitFor(() => expect(posts).toHaveLength(1));
    answer(json([{ id: 'ada', devices: [{ ref: 'r1', ending: 'aaaaaa' }] }]));
    await screen.findByLabelText(/aaaaaa/);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    const sent = answer;
    await user.clear(who);
    await user.type(who, 'bob{Enter}');
    await waitFor(() => expect(posts).toHaveLength(3));
    sent(json({ platform: 'ios' }));
    await waitFor(() => expect(localStorage.getItem('sendwend-studio-test-person')).toBe('ada'));
  });
});

describe('TestSendButton in a test run step (size xs)', () => {
  test('its form opens in place and stays open while typed into, until Cancel', async () => {
    /* What jsdom lacks: the form brings itself into view as it opens and grows. */
    Element.prototype.scrollIntoView = vi.fn<() => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );
    const user = openOn(
      <TestSendButton
        channel="email"
        templateKey="greeting"
        props={undefined}
        label="Really send"
        size="xs"
      />
    );
    await user.click(screen.getByRole('button', { name: 'Really send' }));
    const field = await screen.findByLabelText('Recipient');
    /* Real presses inside the form: no popover is there to call them outside ones. */
    await user.click(field);
    await user.type(field, 'me@example.com');
    await user.click(await screen.findByText(/sent through Resend/));
    expect(screen.getByLabelText('Recipient')).toHaveProperty('value', 'me@example.com');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Recipient')).toBeNull();
    expect(screen.getByRole('button', { name: 'Really send' })).toBeTruthy();
  });
});

test('on a template page, the popover still closes on a press outside it', async () => {
  const user = openOn(
    <div>
      <p>Outside</p>
      <TestSendButton channel="email" templateKey="greeting" props={undefined} />
    </div>
  );
  await user.click(screen.getByRole('button', { name: 'Send test' }));
  await user.click(await screen.findByLabelText('Recipient'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  await user.click(screen.getByText('Outside'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

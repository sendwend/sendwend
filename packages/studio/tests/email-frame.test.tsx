import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { EmailFrame } from '../src/components/email-frame';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test('the frame shows once its document is parsed, without waiting for its images', async () => {
  let readyState = 'loading';
  vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockImplementation(
    () =>
      ({
        URL: 'about:srcdoc',
        readyState,
        documentElement: { getBoundingClientRect: () => ({ height: 478.4 }) },
      }) as unknown as Document
  );
  // Never fires `load`: an image is still on its way
  vi.spyOn(HTMLIFrameElement.prototype, 'srcdoc', 'set').mockImplementation(() => {});
  render(<EmailFrame title="nudge preview" html="<p>Hi</p>" />);

  const frame = screen.getByTitle('nudge preview');
  expect(frame.style.visibility).toBe('hidden');
  readyState = 'interactive';
  await waitFor(() => expect(frame.style.height).toBe('479px'));
  expect(frame.style.visibility).toBe('');
});

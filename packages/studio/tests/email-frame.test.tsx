import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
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

test('an image that arrives after the document was swapped is measured too', () => {
  const doc = document.implementation.createHTMLDocument();
  Object.defineProperties(doc, {
    URL: { value: 'about:srcdoc' },
    readyState: { value: 'complete' },
  });
  let height = 300;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ height }) as DOMRect
  );
  vi.spyOn(HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(doc);
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);

  const { rerender } = render(<EmailFrame title="sale preview" html="<p>Hi</p>" />);
  rerender(<EmailFrame title="sale preview" html='<img src="https://acme.io/banner.png">' />);
  const frame = screen.getByTitle('sale preview');
  expect(frame.style.height).toBe('300px');

  height = 720;
  act(() => void doc.images[0].dispatchEvent(new Event('load')));
  expect(frame.style.height).toBe('720px');
});

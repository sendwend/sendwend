/**
 * The address test sends go to, remembered across pages: a template's Send test fills it in, and a
 * workflow's test run starts from it and shows it on its email buttons.
 */

const RECIPIENT_KEY = 'sendwend-studio-test-recipient';

/** The address last sent to, or '' (also outside a browser, as in tests). */
export function storedRecipient(): string {
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem(RECIPIENT_KEY) ?? '';
}

export function rememberRecipient(to: string): void {
  localStorage.setItem(RECIPIENT_KEY, to);
}

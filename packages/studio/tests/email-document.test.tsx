import { expect, test } from 'vitest';
import { emailDocument } from '../src/utils/email-document';

const own = '<style>@media (prefers-color-scheme: dark){p{color:#fff}}</style><p>Hi</p>';

test("an email's own dark styles show in the dark preview and only there", () => {
  const dark = emailDocument(own, 'dark');
  expect(dark).toContain('@media (min-width:0px){p{color:#fff}}');
  expect(dark).toContain('color-scheme:dark');
  expect(dark).not.toContain('invert(');

  const light = emailDocument(own, 'light');
  expect(light).toContain('@media (max-width:0px){p{color:#fff}}');
  expect(light).toContain('color-scheme:light');
});

test('an email without dark styles is recolored in the dark preview', () => {
  expect(emailDocument('<p>Hi</p>', 'dark')).toContain('invert(');
  expect(emailDocument('<p>Hi</p>', 'light')).not.toContain('invert(');
});

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { ProfileSections } from '../src/components/profile-drawer';

afterEach(cleanup);

test("a person's language is their profile's locale", () => {
  render(<ProfileSections profile={{ id: 'u1', properties: { locale: 'zh-CN' } }} />);
  expect(screen.getByText('Language').nextElementSibling?.textContent).toContain('zh-CN');
  // In its own row, so not among the fields the Studio does not know
  expect(screen.getAllByText('zh-CN')).toHaveLength(1);
  expect(screen.queryByText('locale')).toBeNull();
});

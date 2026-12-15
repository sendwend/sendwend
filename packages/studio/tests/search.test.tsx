import { expect, test } from 'vitest';
import { matchesSearch } from '../src/app/use-search';

const answer = {
  matched: ['welcome'],
  searched: { welcome: ['welcome', 'Welcome'], winback: ['winback', 'Winback'] },
};

test('the database decides for the texts it holds', () => {
  expect(matchesSearch('elc', answer, 'welcome', ['Welcome'])).toBe(true);
  // Held and not matched by the database: no second opinion here
  expect(matchesSearch('win', answer, 'winback', ['Winback'])).toBe(false);
});

test('a text the database does not hold is matched on the page', () => {
  expect(matchesSearch('come back', answer, 'winback', ['Come back soon'])).toBe(true);
  expect(matchesSearch('draft', answer, 'draft_flow', [undefined])).toBe(true);
  expect(matchesSearch('nope', answer, 'draft_flow', ['Draft'])).toBe(false);
});

test('with no answer, and with nothing typed', () => {
  expect(matchesSearch('WIN', undefined, 'winback', [])).toBe(true);
  expect(matchesSearch('x', undefined, 'winback', [])).toBe(false);
  expect(matchesSearch('', answer, 'winback', [])).toBe(true);
});

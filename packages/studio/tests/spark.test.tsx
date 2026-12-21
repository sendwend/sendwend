import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { Spark } from '../src/components/spark';

/* A list's small trend: which way a figure goes, without making much of little. */

afterEach(cleanup);

/** The line's heights, from the top; none when there is no line. */
function heights(values: number[]): number[] {
  const { container } = render(<Spark values={values} />);
  const points = container.querySelector('polyline')?.getAttribute('points') ?? '';
  cleanup();
  return points === '' ? [] : points.split(' ').map((point) => Number(point.split(',')[1]));
}

test('no data and nothing but zeros have no line; a first day and a steady figure do', () => {
  expect(heights([1200])).toEqual([12, 12]);
  expect(heights([])).toEqual([]);
  expect(heights([0, 0, 0])).toEqual([]);
  expect(heights([5, 5, 5])).toEqual([12, 12, 12]);
});

test('a small change shows, but does not climb from bottom to top', () => {
  const [from = 0, to = 0] = heights([100, 101]);
  expect(from - to).toBeGreaterThan(1);
  expect(from - to).toBeLessThan(4);
});

test('a change over 10% fills the height', () => {
  expect(heights([50, 100])).toEqual([23, 1]);
});

test('with a wider scale a day of nothing is still at the bottom', () => {
  const { container } = render(<Spark values={[4, 0, 5]} minSpan={0.5} />);
  expect(container.querySelector('polyline')?.getAttribute('points')).toContain('34.5,23.0');
});

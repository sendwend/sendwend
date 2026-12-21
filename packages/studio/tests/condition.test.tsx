import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getI18n } from 'react-i18next';
import {
  type Condition,
  and,
  compileConfig,
  defineConfig,
  defineContract,
  eq,
  gt,
  inArray,
  not,
  notExists,
  or,
  performed,
  segment,
} from 'sendwend';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as z from 'zod/mini';
import zh from '../src/app/locales/zh-CN/common';
import { ConditionLine, ConditionRules } from '../src/components/condition';
import { SegmentList } from '../src/components/segment-list';

/* A segment's condition in words. Each reads as the engine evaluates it. */

vi.mock(import('@tanstack/react-router'), async (original) => ({
  ...(await original()),
  Link: (({ children, params }: { children: React.ReactNode; params: { id: string } }) => (
    <a href={`/segments/${params.id}`}>{children}</a>
  )) as never,
}));
afterEach(cleanup);

const contract = defineContract({
  events: {
    begin_checkout: z.looseObject({}),
    page_view: z.looseObject({}),
    purchase: z.looseObject({}),
  },
  profile: z.strictObject({
    status: z.enum(['ACTIVE', 'PAST_DUE']),
    auto_renew: z.boolean(),
    seats: z.number(),
    last_purchase_at: z.optional(z.string()),
  }),
});
const { events: e, user: u } = contract;
const active = segment({ id: 'active', name: 'Active', condition: eq(u.status, 'ACTIVE') });

const irOf = (condition: Condition) => {
  const { segments } = compileConfig(
    defineConfig({
      contract,
      workflows: [],
      segments: [active, segment({ id: 'sample', condition })],
    })
  );
  const found = segments.find(({ id }) => id === 'sample');
  if (found === undefined) throw new Error('the sample segment did not compile');
  return found.condition;
};
const line = (condition: Condition) => {
  const { container } = render(
    <ConditionLine
      condition={irOf(condition)}
      segmentName={(id) => (id === 'active' ? 'Active' : id)}
    />
  );
  const text = container.textContent.replace(/\s+/g, ' ').trim();
  cleanup();
  return text;
};

describe('ConditionLine', () => {
  test('one fact', () => {
    expect(line(inArray(u.status, ['ACTIVE', 'PAST_DUE']))).toBe(
      'status is any of ACTIVE or PAST_DUE'
    );
    expect(line(performed(e.purchase))).toBe('Did purchase');
    expect(line(performed(e.purchase, { within: '30 days', count: 2 }))).toBe(
      'Did purchase at least 2 times in the last 30 days'
    );
  });

  test('facts joined', () => {
    expect(line(and(eq(u.auto_renew, false), active))).toBe('auto_renew is false and is in Active');
    expect(line(and(performed(e.begin_checkout), notExists(u.last_purchase_at)))).toBe(
      'Did begin_checkout and last_purchase_at is not set'
    );
  });

  test("an event's filter is set apart from what follows it", () => {
    const amount = { type: 'payload', path: 'amount', op: 'gt', value: 50 } as const;
    const status = { type: 'property', path: 'status', op: 'eq', value: 'ACTIVE' } as const;
    const bought = { type: 'performed', event: 'purchase', where: amount } as const;
    const { container } = render(
      <ConditionLine condition={{ type: 'and', conditions: [bought, status] }} />
    );
    expect(container.textContent).toBe(
      'Did purchase (where amount is more than 50) and status is ACTIVE'
    );
  });

  test('a string that would read as another type keeps its quotes', () => {
    const { container } = render(
      <ConditionLine
        condition={{
          type: 'property',
          path: 'level',
          op: 'in_array',
          values: ['5', 5, 'false', false, ' a', 'b'],
        }}
      />
    );
    expect(container.textContent).toBe('level is any of "5" or 5 or "false" or false or " a" or b');
  });

  test('a denied fact is worded, not wrapped', () => {
    expect(line(not(performed(e.page_view, { within: '30 days' })))).toBe(
      'Did not do page_view in the last 30 days'
    );
    expect(line(not(performed(e.page_view)))).toBe('Never did page_view');
    expect(line(not(performed(e.page_view, { count: 3 })))).toBe(
      'Did not do page_view at least 3 times'
    );
    expect(line(not(eq(u.status, 'ACTIVE')))).toBe('status is not ACTIVE');
    expect(line(not(not(active)))).toBe('Is in Active');
    /* Not "is at most 5": this holds for someone with no seats at all, which that does not. */
    expect(line(not(gt(u.seats, 5)))).toBe('seats is not more than 5');
  });

  test('a group inside another keeps its bounds; a list inside the same list does not', () => {
    const [a, b, c] = [eq(u.auto_renew, true), active, performed(e.purchase)];
    expect(line(and(a, or(b, c)))).toBe('auto_renew is true and (is in Active or did purchase)');
    expect(line(and(or(b, c), a))).toBe('(is in Active or did purchase) and auto_renew is true');
    expect(line(and(a, and(b, c)))).toBe('auto_renew is true and is in Active and did purchase');
    expect(line(not(or(b, c)))).toBe('None of these (is in Active or did purchase)');
    expect(line(and(a, not(and(b, c))))).toBe(
      'auto_renew is true and not all of these (is in Active and did purchase)'
    );
  });
});

describe('in Chinese', () => {
  test('the window comes first, and Chinese words run together', async () => {
    const i18n = getI18n();
    i18n.addResourceBundle('zh-CN', 'translation', zh);
    await i18n.changeLanguage('zh-CN');
    try {
      expect(line(performed(e.purchase, { within: '30 days', count: 2 }))).toMatch(
        /^最近 30\s?天内做过 purchase 至少 2 次$/
      );
      expect(line(and(eq(u.auto_renew, true), or(active, not(performed(e.page_view)))))).toBe(
        'auto_renew 是 true 且 (属于 Active 或从未做过 page_view)'
      );
    } finally {
      await i18n.changeLanguage('en-US');
    }
  });
});

describe('ConditionRules', () => {
  const rows = () => screen.getAllByRole('listitem').map((row) => row.textContent);

  test('one fact stands alone, with no heading', () => {
    const { container } = render(<ConditionRules condition={irOf(performed(e.purchase))} />);
    expect(container.textContent).toBe('Did purchase');
  });

  test('says how the facts are matched, then a line to each; a named segment is linked', () => {
    const { container } = render(
      <ConditionRules
        condition={irOf(and(eq(u.auto_renew, true), active))}
        segmentName={() => 'Active'}
      />
    );
    expect(container.textContent).toMatch(/^Matches all of 2 conditions/);
    expect(rows()).toEqual(['auto_renew is true', 'Is in Active']);
    expect(screen.getByRole('link', { name: 'Active' }).getAttribute('href')).toBe(
      '/segments/active'
    );
  });

  test('an inner group says its own match, and folds', () => {
    const { container } = render(
      <ConditionRules
        condition={irOf(and(eq(u.auto_renew, true), not(or(active, performed(e.purchase)))))}
      />
    );
    const group = container.querySelector('details');
    if (group === null) throw new Error('no group');
    expect(group.open).toBe(true);
    expect(group.querySelector('summary')?.textContent).toBe('Matches none of 2 conditions');
    expect(
      within(group)
        .getAllByRole('listitem')
        .map((row) => row.textContent)
    ).toEqual(['Is in active', 'Did purchase']);
  });

  test("an event's where sits under the event", () => {
    render(
      <ConditionRules
        condition={{
          type: 'performed',
          event: 'purchase',
          where: {
            type: 'or',
            conditions: [
              { type: 'payload', path: 'amount', op: 'gte', value: 50 },
              { type: 'payload', path: 'currency', op: 'eq', value: '' },
            ],
          },
        }}
      />
    );
    expect(screen.getByText('any').parentElement?.textContent).toBe('Matches any of 2 conditions');
    expect(rows()).toEqual(['amount is at least 50', 'currency is ""']);
  });
});

describe('SegmentList', () => {
  const items = [
    { id: 'active', label: 'Active', usedBy: ['welcome', 'winback'], definition: irOf(active) },
    { id: 'gone', usedBy: [] },
  ];

  test('names a segment the list itself does not hold', () => {
    render(
      <SegmentList
        items={[{ id: 'sample', usedBy: [], definition: irOf(active) }]}
        segmentName={(id) => (id === 'active' ? 'Active' : id)}
      />
    );
    expect(screen.getByRole('table').textContent).toContain('Is in Active');
  });

  test('a table: name over condition, who uses it, its size', async () => {
    const onOpen = vi.fn<(id: string) => void>();
    render(<SegmentList items={items} reports={[{ id: 'active', size: 1200 }]} onOpen={onOpen} />);
    const table = within(screen.getByRole('table'));
    expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Segment',
      'Used by',
      'Members',
      'Last 14 days',
    ]);
    const cells = table
      .getAllByRole('row')
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent)
      );
    expect(cells).toEqual([
      ['ActiveIs in Active', '2 workflows', '1.2k', ''],
      ['goneReferenced but not exported from the workflows directory', '—', '—', ''],
    ]);
    /* Once, though the button is inside a row that opens on a click too. */
    await userEvent.click(table.getByRole('button', { name: /^Active/ }));
    expect(onOpen.mock.calls).toEqual([['active']]);
  });
});

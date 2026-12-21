import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { Person } from '../config';
import { Button } from './button';
import { PersonItem, PersonRow } from './person-item';

interface Props {
  /** The page being shown; undefined until it is known. */
  people: readonly Person[] | undefined;
  /** How many there are over every page. */
  total: number;
  /** Zero-based. */
  page: number;
  pageSize: number;
  /** A heading inside the card, where the page's own title does not name the list. */
  title?: string;
  /** Shown in place of the rows when there are none: loading, or nobody. */
  empty: ReactNode;
  onPage: (page: number) => void;
  /**
   * The list got shorter and this page is past its end: go to `lastPage`, and read it again, since a
   * copy kept from before would still count the people who left. `onPage` alone by default.
   */
  onPastEnd?: (lastPage: number) => void;
  onOpen: (person: Person) => void;
  /**
   * Scroll to read on, instead of paging: `people` holds every page read so far, the next one is
   * read once the list's end nears the bottom of the view, and the pager gives way to a count.
   */
  more?: {
    /** Whether there is a page after the last one read. */
    has: boolean;
    /** Whether scrolling to the end reads it; Load more always does. True by default. */
    auto?: boolean;
    /** Whether that page is being read now. */
    loading: boolean;
    load: () => void;
  };
}

/**
 * A page of people on a card, after Sendwend's console: a table from `md` up, a compact list
 * on a phone, and the pager under either. The People page and a segment's members are this list.
 */
export function PeopleList({
  people: rows,
  total,
  page,
  pageSize,
  title,
  empty,
  onPage,
  onPastEnd = onPage,
  onOpen,
  more,
}: Props) {
  const { t, i18n } = useTranslation();
  const number = (value: number) => value.toLocaleString(i18n.language);
  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  const people = rows ?? [];

  /* Someone left since the page before was read, and this one is now past the end. */
  const pastEnd = rows?.length === 0 && page > lastPage;
  useEffect(() => {
    if (pastEnd) onPastEnd(lastPage);
  }, [pastEnd, lastPage, onPastEnd]);

  const sentinel = useNextPage(more);

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-transparent bg-card ring-1 ring-edge">
      {title !== undefined && <h2 className="border-b px-5 py-3 text-sm font-semibold">{title}</h2>}
      {people.length === 0 ? (
        <div className="px-5 py-10 text-center text-sm text-secondary">{empty}</div>
      ) : (
        <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-secondary">
                <tr className="border-b">
                  <th className="px-5 py-2 font-medium">{t('people.columns.person')}</th>
                  <th className="px-3 py-2 font-medium">{t('people.columns.lastSeen')}</th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('people.columns.journeys')}
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    {t('people.columns.messages')}
                  </th>
                  <th className="px-3 py-2 font-medium">{t('people.columns.optedOut')}</th>
                  <th className="px-5 py-2 font-medium">{t('people.columns.status')}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {people.map((person) => (
                  <PersonRow key={person.id} person={person} onOpen={() => onOpen(person)} />
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y md:hidden">
            {people.map((person) => (
              <PersonItem key={person.id} person={person} onOpen={() => onOpen(person)} />
            ))}
          </ul>
        </>
      )}
      {more !== undefined && people.length > 0 && <div ref={sentinel} aria-hidden />}
      {total > 0 && more !== undefined && (
        <div className="flex items-center justify-between gap-3 border-t px-5 py-2.5 text-xs text-secondary">
          <span className="tabular-nums">
            {t('people.showing', {
              from: number(people.length === 0 ? 0 : 1),
              to: number(people.length),
              total: number(total),
            })}
          </span>
          {more.has && (
            <Button size="xs" variant="outline" disabled={more.loading} onClick={more.load}>
              {more.loading ? t('common.loading') : t('common.loadMore')}
            </Button>
          )}
        </div>
      )}
      {total > 0 && more === undefined && (
        <div className="flex items-center justify-between gap-3 border-t px-5 py-2.5 text-xs text-secondary">
          <span className="tabular-nums">
            {t('people.showing', {
              from: number(total === 0 ? 0 : page * pageSize + 1),
              to: number(Math.min((page + 1) * pageSize, total)),
              total: number(total),
            })}
          </span>
          {total > pageSize && (
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={page === 0}
                onClick={() => onPage(page - 1)}
              >
                {t('common.previous')}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={page >= lastPage}
                onClick={() => onPage(page + 1)}
              >
                {t('common.next')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A marker under the last row that reads the next page as it comes within a screen of the view.
 * `scrollMargin` for the shell's scrolling column, which clips the list before the viewport.
 */
export function useNextPage(more: Props['more']) {
  const ref = useRef<HTMLDivElement>(null);
  const ready = more !== undefined && more.has && more.auto !== false && !more.loading;
  const load = useRef(more?.load);
  useEffect(() => {
    load.current = more?.load;
  });
  useEffect(() => {
    const element = ref.current;
    if (!ready || element === null || typeof IntersectionObserver === 'undefined') return;
    const seen = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) load.current?.();
      },
      { rootMargin: '600px', scrollMargin: '600px' }
    );
    seen.observe(element);
    return () => seen.disconnect();
  }, [ready]);
  return ref;
}

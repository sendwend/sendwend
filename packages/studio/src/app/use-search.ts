import { useQuery } from '@tanstack/react-query';
import type { SearchAnswer, SearchKind, StatsSource } from '../config';
import { useDebounced } from './use-debounced';

/**
 * Whether a definition is in a search's answer. The database decides for every text it holds
 * (`searched`); a text it does not hold — a template's title, a name changed but not deployed
 * yet — is matched here, so that nothing on the page is out of the search's reach.
 */
export function matchesSearch(
  needle: string,
  answer: SearchAnswer | undefined,
  id: string,
  texts: readonly (string | undefined)[]
): boolean {
  if (needle === '' || answer?.matched.includes(id) === true) return true;
  const held = answer?.searched[id] ?? [];
  const lower = needle.toLowerCase();
  return [id, ...texts].some(
    (text) => text !== undefined && !held.includes(text) && text.toLowerCase().includes(lower)
  );
}

/**
 * The list pages' search, asked of the stats source. Without one that searches, while it answers
 * or when it fails, the page's own texts are matched instead.
 */
export function useSearch(stats: StatsSource | undefined, kind: SearchKind, query: string) {
  const needle = query.trim();
  const asked = useDebounced(needle);
  const { data } = useQuery({
    queryKey: ['search', kind, asked],
    queryFn: async () => (await stats?.search?.(kind, asked)) ?? { matched: [], searched: {} },
    enabled: stats?.search !== undefined && asked !== '',
  });
  const answer = asked === needle ? data : undefined;
  return (id: string, ...texts: (string | undefined)[]) => matchesSearch(needle, answer, id, texts);
}

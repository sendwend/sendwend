import { useTranslation } from 'react-i18next';
import { Retry } from '../empty';

export type StatsStatus = 'pending' | 'error' | 'empty' | 'ready';

/**
 * What a stats-driven panel is looking at. The three non-ready states used to
 * collapse into one "No data": a slow source showed it while loading, and a
 * failing one showed it for good once the toast had gone.
 */
export function statsStatus(
  query: { isPending: boolean; isError: boolean },
  count: number
): StatsStatus {
  if (query.isPending) return 'pending';
  if (query.isError) return 'error';
  return count === 0 ? 'empty' : 'ready';
}

/** The message of a failed query, for a line the toast's disappearance does not take away. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The one line a panel shows instead of its data: loading, the failure, or
 * that the range is empty. `role` lets a screen reader tell the three apart
 * the way the copy does.
 */
export function StatsNotice({
  status,
  query,
  empty,
  className = 'mt-6 text-sm',
}: {
  status: Exclude<StatsStatus, 'ready'>;
  /** The query behind the panel: a failure says why, and can be tried again. */
  query?: { error: unknown; isFetching: boolean; refetch: () => unknown };
  /** The empty-state copy: panels word theirs differently. */
  empty: string;
  className?: string;
}) {
  const { t } = useTranslation();
  if (status === 'pending') {
    return (
      <p role="status" className={`${className} text-muted`}>
        {t('metrics.loading')}
      </p>
    );
  }
  if (status === 'error') {
    return (
      <div className={`${className} flex flex-wrap items-center gap-x-3 gap-y-2`}>
        <p role="alert" className="text-red-700 dark:text-red-300">
          {t('metrics.error', { message: errorMessage(query?.error) })}
        </p>
        {query !== undefined && <Retry query={query} />}
      </div>
    );
  }
  return <p className={`${className} text-muted`}>{empty}</p>;
}

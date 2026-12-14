import { Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../utils/cn';

const REPO = 'sendwend/sendwend';
const URL = `https://github.com/${REPO}`;
const CACHE_KEY = 'sendwend-studio-github-stars';
/** A day: the count is a nudge, not a metric, and GitHub rate-limits unauthenticated calls. */
const CACHE_MS = 24 * 60 * 60 * 1000;

/** GitHub's mark (lucide dropped brand icons), drawn in currentColor. */
function GitHubMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className={cn('fill-current', className)}>
      <path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57v-2c-3.34.73-4.04-1.6-4.04-1.6-.55-1.4-1.34-1.77-1.34-1.77-1.08-.74.09-.73.09-.73 1.2.09 1.83 1.24 1.83 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.31.76-1.6-2.67-.31-5.47-1.34-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.62-5.48 5.92.42.36.81 1.1.81 2.22v3.29c0 .32.21.7.82.58A12 12 0 0 0 12 .3" />
    </svg>
  );
}

/** The repository's star count, cached for a day; undefined until known or when GitHub is out of reach. */
function useStars(): number | undefined {
  const [stars, setStars] = useState<number | undefined>(() => {
    try {
      const cached = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as {
        stars: number;
        at: number;
      } | null;
      return cached !== null && Date.now() - cached.at < CACHE_MS ? cached.stars : undefined;
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    if (stars !== undefined) return;
    const controller = new AbortController();
    fetch(`https://api.github.com/repos/${REPO}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : undefined))
      .then((body: { stargazers_count?: unknown } | undefined) => {
        const count = body?.stargazers_count;
        if (typeof count !== 'number') return;
        setStars(count);
        try {
          localStorage.setItem(CACHE_KEY, JSON.stringify({ stars: count, at: Date.now() }));
        } catch {
          // Not remembered; asked again next visit.
        }
      })
      .catch(() => {
        // Offline or rate-limited: the link still works without a count.
      });
    return () => controller.abort();
  }, [stars]);

  return stars;
}

const compact = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(value);

/**
 * The sidebar's footer link to the open-source repository: GitHub's mark, "Star on GitHub" and a
 * Star pill with the live count, so starring is one click away. Collapsed, only the mark.
 */
export function GitHubStar({ collapsed = false }: { collapsed?: boolean }) {
  const { t } = useTranslation();
  const stars = useStars();
  return (
    <a
      href={URL}
      target="_blank"
      rel="noreferrer"
      title={collapsed ? t('nav.github') : undefined}
      aria-label={t('nav.github')}
      className={cn(
        'flex shrink-0 items-center gap-2.5 overflow-hidden rounded-lg px-2.5 py-2 text-sm font-medium whitespace-nowrap',
        'text-secondary transition-colors hover:bg-selected hover:text-primary'
      )}
    >
      <GitHubMark className="size-4 shrink-0" />
      {!collapsed && (
        <>
          <span className="min-w-0 flex-1 truncate">{t('nav.starOnGitHub')}</span>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-secondary ring-1 ring-edge">
            <Star size={12} aria-hidden className="shrink-0" />
            {stars === undefined ? t('nav.star') : compact(stars)}
          </span>
        </>
      )}
    </a>
  );
}

import { useQuery } from '@tanstack/react-query';
import { Link, createRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Badge } from '../../components/badge';
import { Card, CardHeader } from '../../components/card';
import { EmailStatusBadge, otherOptOuts } from '../../components/email-status';
import { PersonAvatar, PersonStatus, personName, useAgo } from '../../components/person-item';
import { ProfileSections } from '../../components/profile-drawer';
import { Stat } from '../../components/stat';
import { Timeline } from '../../components/timeline';
import type { Person } from '../../config';
import { cn } from '../../utils/cn';
import { displayName } from '../../utils/label';
import { LoadError, LoadFailure, Missing, MissingSource } from '../empty';
import { PageHeader } from '../page-header';
import { Route as rootRoute } from './__root';

/**
 * One person, on a page of their own, after Sendwend's console person page: who they are
 * (avatar, name, first and last seen; email and id are in the profile beside), what the engine is doing with them (journeys,
 * messages, segments, opt-outs, the timeline of what happened to them) and their full profile record.
 */
function PersonPage() {
  const { id } = personRoute.useParams();
  const { config } = personRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const ago = useAgo();

  /* Whether the source can look anyone up at all. */
  const known = config.stats?.person !== undefined || config.stats?.people !== undefined;
  const personQuery = useQuery({
    queryKey: ['person', id],
    queryFn: async (): Promise<Person | null> => {
      if (config.stats?.person !== undefined) return (await config.stats.person(id)) ?? null;
      /* Without a lookup, the People query narrowed to this id. */
      const page = await config.stats?.people?.({ limit: 1, offset: 0, search: id });
      return page?.people.find((candidate) => candidate.id === id) ?? null;
    },
    enabled: known,
  });

  const person = personQuery.data;

  const timelineQuery = useQuery({
    queryKey: ['timeline', id],
    queryFn: async () => (await config.stats?.timeline?.(id)) ?? [],
    enabled: config.stats?.timeline !== undefined,
  });

  const timeline = timelineQuery.data;

  const name = person ? personName(person) : id;
  const number = (value: number) => value.toLocaleString(i18n.language);

  if (person === null) {
    return (
      <div className="flex-1">
        <PageHeader parent={{ label: t('nav.people'), to: '/people' }} title={name} />
        <Missing title={t('people.notFound', { id })} to="/people" back={t('people.backTo')}>
          {t('people.notFoundHint')}
        </Missing>
      </div>
    );
  }

  return (
    <div className="flex-1">
      <PageHeader parent={{ label: t('nav.people'), to: '/people' }} title={name} />
      <div className="px-6 pt-2 pb-6">
        {!known ? (
          <MissingSource
            stats={config.stats}
            functions={['person', 'timeline']}
            title={t('people.noSource')}
          />
        ) : person === undefined && personQuery.isError ? (
          <LoadFailure title={t('people.personFailed')} query={personQuery} />
        ) : person === undefined ? (
          <Card className="px-5 py-10 text-center text-sm text-secondary">
            {t('common.loading')}
          </Card>
        ) : (
          <>
            {/* A refresh that failed: what was read before stays. */}
            {personQuery.isError && (
              <LoadError title={t('people.personFailed')} query={personQuery} className="mb-6" />
            )}
            <div className="mb-6 flex items-center gap-4">
              <PersonAvatar name={name} picture={person.properties?.picture} size="lg" />
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-2xl font-semibold tracking-tight">{name}</h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-sm text-secondary">
                  {person.createdAt !== undefined && (
                    <span>
                      {t('people.firstSeen', {
                        date: new Date(person.createdAt).toLocaleDateString(i18n.language),
                      })}
                    </span>
                  )}
                  <span>{t('people.lastSeen', { ago: ago(person.lastSeenAt) })}</span>
                </div>
              </div>
              <PersonStatus person={person} />
            </div>

            <div className="grid gap-6 lg:grid-cols-3">
              <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Stat
                    label={t('people.columns.journeys')}
                    value={person.journeys ? number(person.journeys.active) : '—'}
                    {...(person.journeys
                      ? { hint: t('people.ofTotal', { total: number(person.journeys.total) }) }
                      : {})}
                  />
                  <Stat
                    label={t('people.sent')}
                    value={person.messages ? number(person.messages.sent) : '—'}
                  />
                  <Stat
                    label={t('people.openedLabel')}
                    value={person.messages ? number(person.messages.opened) : '—'}
                  />
                  <Stat
                    label={t('people.clickedLabel')}
                    value={person.messages ? number(person.messages.clicked) : '—'}
                  />
                </div>
                <div
                  className={cn('grid gap-3', person.segments !== undefined && 'sm:grid-cols-2')}
                >
                  {person.segments !== undefined && (
                    <Card>
                      <CardHeader
                        title={t('nav.segments')}
                        description={t('people.segmentsHint')}
                      />
                      {person.segments.length === 0 ? (
                        <p className="px-4 py-3 text-sm text-secondary sm:px-5">
                          {t('people.noSegments')}
                        </p>
                      ) : (
                        <ul className="py-1.5">
                          {person.segments.map((segment) => (
                            <li key={segment.id}>
                              <Link
                                to="/segments/$id"
                                params={{ id: segment.id }}
                                className="flex items-baseline justify-between gap-3 px-4 py-1.5 text-sm transition-colors outline-none hover:bg-hover focus-visible:bg-hover sm:px-5"
                              >
                                <span className="min-w-0 truncate font-medium">
                                  {displayName(
                                    config.segments.find(({ id: key }) => key === segment.id)?.meta
                                      ?.name,
                                    segment.id
                                  )}
                                </span>
                                {segment.since !== undefined && (
                                  <span
                                    className="shrink-0 text-xs text-secondary"
                                    title={new Date(segment.since).toLocaleString(i18n.language)}
                                  >
                                    {t('people.joinedSegment', { ago: ago(segment.since) })}
                                  </span>
                                )}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </Card>
                  )}
                  <Card>
                    <CardHeader
                      title={t('people.columns.optedOut')}
                      description={t('people.optedOutHint')}
                    />
                    {person.emailSubscription !== undefined && (
                      <div className="border-b px-4 py-3 sm:px-5" data-testid="person-email-status">
                        <div className="flex flex-wrap items-center gap-1.5 text-sm">
                          <span className="font-medium">{t('people.emailStatus.label')}</span>
                          <EmailStatusBadge subscription={person.emailSubscription} />
                          {person.emailSubscription.since !== undefined && (
                            <span className="text-xs text-secondary">
                              {t('people.emailStatus.since', {
                                date: new Date(person.emailSubscription.since).toLocaleDateString(
                                  i18n.language
                                ),
                              })}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-xs text-secondary">
                          {t(`people.emailStatus.hint.${person.emailSubscription.status}`)}
                        </p>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1.5 px-4 py-3 sm:px-5">
                      {otherOptOuts(person.optedOut ?? [], person.emailSubscription).length ===
                      0 ? (
                        <span className="text-sm text-secondary">{t('people.noOptOuts')}</span>
                      ) : (
                        otherOptOuts(person.optedOut ?? [], person.emailSubscription).map(
                          (topic) => (
                            <Badge key={topic} tone="amber">
                              {topic}
                            </Badge>
                          )
                        )
                      )}
                    </div>
                  </Card>
                </div>
                {timelineQuery.isError && (
                  <LoadError title={t('timeline.failed')} query={timelineQuery} />
                )}
                {timeline !== undefined && <Timeline items={timeline} />}
              </div>
              {/* The profile in a side column: compact, collapsible groups, as in the drawer, and
                  only as tall as they are: the grid would stretch it along the whole timeline. */}
              <Card className="self-start px-4 pb-2 sm:px-5 [&>section:first-child]:border-t-0">
                <ProfileSections profile={person} />
              </Card>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export const personRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/people/$id',
  component: PersonPage,
});

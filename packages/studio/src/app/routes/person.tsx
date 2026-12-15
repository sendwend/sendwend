import { useQuery } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Badge } from '../../components/badge';
import { Card, CardHeader } from '../../components/card';
import { PersonAvatar, PersonStatus, personName, useAgo } from '../../components/person-item';
import { ProfileSections } from '../../components/profile-drawer';
import { Stat } from '../../components/stat';
import { Timeline } from '../../components/timeline';
import type { Person } from '../../config';
import { PageHeader } from '../page-header';
import { Route as rootRoute } from './__root';

/**
 * One person, on a page of their own, after Sendwend's console person page: who they are
 * (avatar, name, first and last seen; email and id are in the profile beside), what the engine is doing with them (journeys,
 * messages, opt-outs, the timeline of what happened to them) and their full profile record.
 */
function PersonPage() {
  const { id } = personRoute.useParams();
  const { config } = personRoute.useRouteContext();
  const { t, i18n } = useTranslation();
  const ago = useAgo();

  const { data: person, isPending } = useQuery({
    queryKey: ['person', id],
    queryFn: async (): Promise<Person | null> => {
      if (config.stats?.person !== undefined) return (await config.stats.person(id)) ?? null;
      /* Without a lookup, the People query narrowed to this id. */
      const page = await config.stats?.people?.({ limit: 1, offset: 0, search: id });
      return page?.people.find((candidate) => candidate.id === id) ?? null;
    },
    enabled: config.stats?.person !== undefined || config.stats?.people !== undefined,
  });

  const { data: timeline } = useQuery({
    queryKey: ['timeline', id],
    queryFn: async () => (await config.stats?.timeline?.(id)) ?? [],
    enabled: config.stats?.timeline !== undefined,
  });

  const name = person ? personName(person) : id;
  const number = (value: number) => value.toLocaleString(i18n.language);

  return (
    <div className="flex-1">
      <PageHeader parent={{ label: t('nav.people'), to: '/people' }} title={name} />
      <div className="px-6 pt-2 pb-6">
        {person === undefined || person === null ? (
          <Card>
            <div className="px-5 py-10 text-center text-sm text-secondary">
              {isPending && (config.stats?.person ?? config.stats?.people) !== undefined
                ? t('common.loading')
                : t('people.notFound', { id })}
            </div>
          </Card>
        ) : (
          <>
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
                <Card>
                  <CardHeader
                    title={t('people.columns.optedOut')}
                    description={t('people.optedOutHint')}
                  />
                  <div className="flex flex-wrap gap-1.5 px-4 py-3 sm:px-5">
                    {(person.optedOut ?? []).length === 0 ? (
                      <span className="text-sm text-secondary">{t('people.noOptOuts')}</span>
                    ) : (
                      (person.optedOut ?? []).map((topic) => (
                        <Badge key={topic} tone="amber">
                          {topic}
                        </Badge>
                      ))
                    )}
                  </div>
                </Card>
                {timeline !== undefined && <Timeline items={timeline} />}
              </div>
              {/* The profile in a side column: compact, collapsible groups, as in the drawer. */}
              <Card className="px-4 pb-2 sm:px-5 [&>section:first-child]:border-t-0">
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

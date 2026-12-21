import { useQuery } from '@tanstack/react-query';
import { Outlet, createRoute, useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConditionIR, WorkflowIR } from 'sendwend';
import { EmptyState } from '../../components/empty-state';
import { NoSegments } from '../../components/illustration/spots';
import { SearchInput } from '../../components/input/search-input';
import { SegmentList } from '../../components/segment-list';
import { displayName } from '../../utils/label';
import { DocsLink, LoadError, NoMatches, SourceNotice } from '../empty';
import { PageHeader } from '../page-header';
import { useSearch } from '../use-search';
import { Route as rootRoute } from './__root';

/**
 * Segments referenced by these workflows, derived from IR the same way the
 * email list is — so a segment used in a condition but never passed to the
 * config is visible rather than silently missing.
 */
export function collectSegmentRefs(irs: WorkflowIR[]): { id: string; usedBy: string[] }[] {
  const byName = new Map<string, Set<string>>();

  const walkCondition = (condition: ConditionIR | undefined, workflow: string) => {
    if (condition === undefined) return;
    switch (condition.type) {
      case 'segment': {
        const set = byName.get(condition.segment) ?? new Set();
        set.add(workflow);
        byName.set(condition.segment, set);
        break;
      }
      case 'and':
      case 'or':
        for (const child of condition.conditions) walkCondition(child, workflow);
        break;
      case 'not':
        walkCondition(condition.condition, workflow);
        break;
      default:
        break;
    }
  };

  const walkNodes = (nodes: WorkflowIR['flow'], workflow: string) => {
    for (const node of nodes) {
      if (node.type === 'branch') {
        for (const branchCase of node.cases) {
          walkCondition(branchCase.condition, workflow);
          walkNodes(branchCase.flow, workflow);
        }
        if (node.otherwise) walkNodes(node.otherwise, workflow);
      }
      if (node.type === 'filter') walkCondition(node.condition, workflow);
      if (node.type === 'wait_until') {
        walkCondition(node.condition, workflow);
        if (Array.isArray(node.onTimeout)) walkNodes(node.onTimeout, workflow);
      }
      if (node.type === 'cohort') for (const arm of node.arms) walkNodes(arm.flow, workflow);
    }
  };

  for (const ir of irs) {
    if (ir.trigger.type === 'segment') {
      const set = byName.get(ir.trigger.segment) ?? new Set();
      set.add(ir.id);
      byName.set(ir.trigger.segment, set);
    }
    if (ir.trigger.type === 'event') walkCondition(ir.trigger.filter, ir.id);
    walkCondition(ir.goal?.condition, ir.id);
    walkCondition(ir.exitWhen, ir.id);
    walkNodes(ir.flow, ir.id);
  }

  return [...byName.entries()]
    .map(([id, usedBy]) => ({ id, usedBy: [...usedBy] }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Every segment the studio shows: each deployed one — referenced by a workflow or not, since a
 * segment is an audience worth watching on its own — plus each one a workflow references without
 * it being deployed (shown as not defined). The IR only adds who uses it.
 */
export function collectSegments(
  irs: WorkflowIR[],
  deployed: readonly { id: string }[]
): { id: string; usedBy: string[] }[] {
  const byId = new Map(collectSegmentRefs(irs).map((ref) => [ref.id, ref]));
  for (const { id } of deployed) {
    if (!byId.has(id)) byId.set(id, { id, usedBy: [] });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function Segments() {
  const { config } = segmentsRoute.useRouteContext();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const refs = useMemo(
    () => collectSegments(Object.values(config.workflows), config.segments),
    [config]
  );

  const items = useMemo(() => {
    /** Definitions come from the compiled segments; a reference alone gives only a name. */
    const declared = new Map(config.segments.map((segment) => [segment.id, segment]));
    return refs.map((ref) => {
      const found = declared.get(ref.id);
      return {
        ...ref,
        ...(found !== undefined ? { definition: found.condition } : {}),
        ...(found?.meta?.name !== undefined ? { label: found.meta.name } : {}),
        ...(found?.meta?.description !== undefined ? { description: found.meta.description } : {}),
      };
    });
  }, [refs, config]);

  /* Everything a segment is known by: key, label, description. */
  const matches = useSearch(config.stats, 'segments', query);
  const filtered = items.filter((item) => matches(item.id, item.label, item.description));

  const reportsQuery = useQuery({
    queryKey: ['segment-reports'],
    queryFn: async () => (await config.stats?.segments?.()) ?? [],
    enabled: config.stats?.segments !== undefined,
  });
  const reports = reportsQuery.data;

  if (refs.length === 0) {
    return (
      <>
        <PageHeader title={t('segments.title')} />
        <div className="flex flex-1 flex-col px-6 pb-6">
          <EmptyState
            fill
            art={<NoSegments />}
            title={t('segments.none')}
            actions={<DocsLink page="segments">{t('empty.docs.segments')}</DocsLink>}
          >
            {t('segments.noneText')}
          </EmptyState>
        </div>
      </>
    );
  }

  return (
    /* Nothing here scrolls: the shell's content column is the one scrollport. */
    <div className="flex-1">
      <PageHeader
        title={t('segments.title')}
        description={t(
          config.stats?.segments === undefined
            ? 'segments.listDescriptionCode'
            : 'segments.listDescription'
        )}
      >
        <SearchInput
          size="md"
          className="sm:flex-1"
          placeholder={t('segments.searchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </PageHeader>
      <div className="px-6 pb-6">
        {config.stats?.segments === undefined && (
          <SourceNotice
            stats={config.stats}
            functions={['segments']}
            title={t('segments.noSizes')}
          />
        )}
        {reportsQuery.isError && (
          <LoadError title={t('segments.sizesFailed')} query={reportsQuery} className="mb-3" />
        )}
        {filtered.length === 0 ? (
          <NoMatches
            title={t('segments.noMatches', { query: query.trim() })}
            onClear={() => setQuery('')}
          />
        ) : (
          <SegmentList
            items={filtered}
            segmentName={(id) =>
              displayName(config.segments.find((segment) => segment.id === id)?.meta?.name, id)
            }
            {...(reports !== undefined ? { reports } : {})}
            onOpen={(id) => void navigate({ to: '/segments/$id', params: { id } })}
          />
        )}
      </div>
    </div>
  );
}

export const segmentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/segments',
  component: Segments,
});

/* ------------------------------- Detail shell ------------------------------ */

function SegmentDetail() {
  const { id } = segmentDetailRoute.useParams();
  const { config } = segmentDetailRoute.useRouteContext();
  const { t } = useTranslation();

  /* No tabs: there is exactly one view here, and a strip of one can never do anything. */
  const declared = config.segments.find((segment) => segment.id === id);
  return (
    <div className="flex flex-1 flex-col">
      <PageHeader
        parent={{ label: t('nav.segments'), to: '/segments' }}
        title={displayName(declared?.meta?.name, id)}
      />

      <div className="flex flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}

export const segmentDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/segments/$id',
  component: SegmentDetail,
});

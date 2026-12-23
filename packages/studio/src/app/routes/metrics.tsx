import { useQuery } from '@tanstack/react-query';
import { createRoute, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ALL_CHANNELS_ICON, CHANNEL_ICON } from '../../components/channel-icon';
import { type DateRange, DateRangePicker, lastDays } from '../../components/date-range';
import { Select } from '../../components/select';
import { findNode } from '../../components/template-refs';
import {
  type Granularity,
  METRIC_CHANNELS,
  type MessageStat,
  type MetricChannel,
} from '../../config';
import { lookup } from '../../utils/lookup';
import { lookupTemplate } from '../../utils/template-content';
import { MissingSource } from '../empty';
import { MetricCards, previousRange } from '../metrics/cards';
import { LinksTable } from '../metrics/links-table';
import { MessageTable } from '../metrics/message-table';
import { StatsNotice, statsStatus } from '../metrics/query-state';
import { Route as rootRoute } from './__root';
import { workflowDetailRoute } from './workflows';

/** Sentinel for "no channel filter" — a `<select>` value cannot be undefined. */
const ALL = 'all';

const GRANULARITIES: Granularity[] = ['day', 'week', 'month'];

const asChannel = (value: string): MetricChannel | undefined =>
  METRIC_CHANNELS.find((channel) => channel === value);

/**
 * A workflow's Overview: how the funnel is doing right now (four cards), which
 * single send is dragging the rest down (message metrics), and what people
 * clicked (links). One range, one granularity and one channel drive all three,
 * because three panels disagreeing about which fortnight they cover is worse
 * than no panels at all.
 */
export function MetricsTab() {
  const { id = '' } = useParams({ strict: false });
  const { config } = rootRoute.useRouteContext();
  const { t } = useTranslation();

  const [range, setRange] = useState<DateRange>(() => lastDays(30));
  const [granularity, setGranularity] = useState<Granularity>('day');
  const [channel, setChannel] = useState<MetricChannel | undefined>(undefined);
  const [sortAscending, setSortAscending] = useState(true);

  const ir = lookup(config.workflows, id);
  const workflowName = ir?.id ?? '';

  const pointsQuery = useQuery({
    queryKey: ['metrics', workflowName, range.from, range.to, granularity, channel ?? ALL],
    queryFn: async () =>
      (await config.stats?.metrics?.(workflowName, { ...range, granularity, channel })) ?? [],
    enabled: ir !== undefined && config.stats?.metrics !== undefined,
  });
  const points = pointsQuery.data;

  const previous = previousRange(range);
  const { data: previousPoints } = useQuery({
    queryKey: ['metrics', workflowName, previous.from, previous.to, granularity, channel ?? ALL],
    queryFn: async () =>
      (await config.stats?.metrics?.(workflowName, { ...previous, granularity, channel })) ?? [],
    enabled: ir !== undefined && config.stats?.metrics !== undefined,
  });

  const linksQuery = useQuery({
    queryKey: ['links', workflowName, range.from, range.to, channel ?? ALL],
    queryFn: async () => (await config.stats?.links?.(workflowName, { ...range, channel })) ?? [],
    enabled: ir !== undefined && config.stats?.links !== undefined,
  });
  const links = linksQuery.data;

  const messagesQuery = useQuery({
    queryKey: ['message-stats', workflowName, range.from, range.to, channel ?? ALL],
    queryFn: async () =>
      (await config.stats?.messages?.(workflowName, { ...range, channel })) ?? [],
    enabled: ir !== undefined && config.stats?.messages !== undefined,
  });
  const messages = messagesQuery.data;

  /* The same glyphs the message table puts in front of its rows: a channel has
     to read the same in the picker as it does in the data it filters. */
  const channelOptions = [
    { value: ALL, label: t('metrics.channel.all'), icon: ALL_CHANNELS_ICON },
    ...METRIC_CHANNELS.map((value) => ({
      value,
      label: t(`metrics.channel.${value}`),
      icon: CHANNEL_ICON[value],
    })),
  ];

  /**
   * What a message is called: the node's own label first (the author named
   * this send), then the template module's name, then the registry key — which
   * is wire identity and the last thing anyone wants to read.
   */
  const nameOf = (row: MessageStat): string => {
    const label = ir === undefined ? undefined : findNode(ir, row.nodeId)?.label?.trim();
    if (label !== undefined && label !== '') return label;
    /* The row's own channel picks the registry: one key can name an email and a push. */
    const found = lookupTemplate(
      config,
      row.channel.startsWith('push') ? 'push' : row.channel,
      row.template
    );
    const moduleName = found?.entry.title.trim();
    return moduleName !== undefined && moduleName !== '' ? moduleName : row.template;
  };

  const rows = (messages ?? []).map((row) => ({ row, label: nameOf(row) }));
  rows.sort((a, b) => (sortAscending ? 1 : -1) * a.label.localeCompare(b.label));

  if (config.stats?.metrics === undefined) {
    return (
      <div className="flex-1 px-6 pt-2 pb-6">
        <MissingSource
          stats={config.stats}
          functions={['metrics', 'messages', 'links']}
          title={t('metrics.noSource')}
        />
      </div>
    );
  }

  const buckets = points ?? [];
  const cardsStatus = statsStatus(pointsQuery, buckets.length);

  return (
    <div className="flex-1 p-6">
      <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker value={range} onChange={setRange} />
        <Select
          size="sm"
          className="w-28"
          aria-label={t('metrics.granularity.label')}
          value={granularity}
          options={GRANULARITIES.map((value) => ({
            value,
            label: t(`metrics.granularity.${value}`),
          }))}
          onChange={(value) => setGranularity(GRANULARITIES.find((g) => g === value) ?? 'day')}
        />
        <Select
          size="sm"
          className="w-56"
          aria-label={t('metrics.channel.label')}
          value={channel ?? ALL}
          options={channelOptions}
          onChange={(value) => setChannel(asChannel(value))}
        />
      </div>

      {cardsStatus === 'ready' ? (
        <MetricCards buckets={buckets} previousPoints={previousPoints} granularity={granularity} />
      ) : (
        <StatsNotice status={cardsStatus} query={pointsQuery} empty={t('metrics.noData')} />
      )}

      {config.stats.messages !== undefined && (
        <MessageTable
          rows={rows}
          query={messagesQuery}
          channel={channel}
          sortAscending={sortAscending}
          onToggleSort={() => setSortAscending((ascending) => !ascending)}
        />
      )}

      {config.stats.links !== undefined && <LinksTable links={links} query={linksQuery} />}
    </div>
  );
}

export const workflowMetricsRoute = createRoute({
  getParentRoute: () => workflowDetailRoute,
  path: '/',
  component: MetricsTab,
});

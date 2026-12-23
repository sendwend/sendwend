import type { UseQueryResult } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { TEMPLATE_ICON, channelIcon } from '../../components/channel-icon';
import type { MessageStat, MetricChannel } from '../../config';
import { FunnelCell, NoStageCell, Panel, SkippedCell } from './cells';
import { SENT_SHARE, share } from './format';
import { StatsNotice, statsStatus } from './query-state';

/** A post to a team channel: nobody's open, click or opt-out is ever known for it. */
const isTeamPost = (row: MessageStat) => row.channel === 'slack' || row.channel === 'discord';

const MESSAGE_COLUMNS = ['sent', 'delivered', 'opened', 'clicked', 'unsubscribed'] as const;
const SKIPPED_COLUMN = 'skipped';

/** The totals row, summed here so it can never disagree with the rows above it. */
function totalsOf(rows: readonly MessageStat[]) {
  const sums = rows.reduce(
    (total, row) => ({
      sent: total.sent + row.sent,
      delivered: total.delivered + row.delivered,
      opened: total.opened + row.opened,
      clicked: total.clicked + row.clicked,
      unsubscribed: total.unsubscribed + row.unsubscribed,
      noDevice: total.noDevice + (row.skipped?.noDevice ?? 0),
      optedOut: total.optedOut + (row.skipped?.optedOut ?? 0),
      /* A step that skipped no one reports nobody reached: its copies stand in for its people */
      reached: total.reached + (row.skipped?.reached ?? row.sent),
    }),
    {
      sent: 0,
      delivered: 0,
      opened: 0,
      clicked: 0,
      unsubscribed: 0,
      noDevice: 0,
      optedOut: 0,
      reached: 0,
    }
  );
  const { noDevice, optedOut, reached, ...rest } = sums;
  return {
    ...rest,
    skipped: noDevice + optedOut > 0 ? { noDevice, optedOut, reached } : undefined,
  };
}

/** Message metrics: one row per send site and channel, under a totals row, sortable by name. */
export function MessageTable({
  rows,
  query,
  channel,
  sortAscending,
  onToggleSort,
}: {
  /** The rows with the name each is shown by, already sorted. */
  rows: readonly { row: MessageStat; label: string }[];
  query: UseQueryResult;
  /** The channel filter, for the empty-state copy. */
  channel: MetricChannel | undefined;
  sortAscending: boolean;
  onToggleSort: () => void;
}) {
  const { t } = useTranslation();
  /*
   * The total is of the messages people got, as the cards above count them: team posts beside
   * them are listed, not added, or no open rate here would match its card.
   */
  const toPeople = rows.filter(({ row }) => !isTeamPost(row));
  const onlyTeam = toPeople.length === 0;
  const totals = totalsOf((onlyTeam ? rows : toPeople).map((entry) => entry.row));
  /* Only where some step skipped someone: a source that does not report skips shows no column */
  const showSkipped = rows.some(({ row }) => row.skipped !== undefined);
  const columnCount = MESSAGE_COLUMNS.length + (showSkipped ? 1 : 0);

  const messagesStatus = statsStatus(query, rows.length);

  return (
    <Panel title={t('metrics.messages.title')}>
      <table className="w-full border-separate border-spacing-0 text-sm [&_tr>*:last-child]:pr-5">
        <thead>
          <tr className="text-left text-xs font-semibold">
            <th className="border-b border-border px-5 py-2.5">
              <button
                type="button"
                className="inline-flex items-center gap-1"
                onClick={onToggleSort}
              >
                {t('metrics.messages.actionName')}
                {sortAscending ? (
                  <ChevronUp size={14} strokeWidth={2} aria-hidden className="text-muted" />
                ) : (
                  <ChevronDown size={14} strokeWidth={2} aria-hidden className="text-muted" />
                )}
              </button>
            </th>
            {showSkipped && (
              <th className="w-32 border-b border-border px-4 py-2.5">
                {t(`metrics.messages.${SKIPPED_COLUMN}`)}
              </th>
            )}
            {MESSAGE_COLUMNS.map((column) => (
              <th key={column} className="w-32 border-b border-border px-4 py-2.5">
                {t(`metrics.messages.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {messagesStatus !== 'ready' ? (
            <tr>
              <td className="px-5 py-4" colSpan={columnCount + 1}>
                <StatsNotice
                  status={messagesStatus}
                  query={query}
                  empty={t(
                    channel === undefined
                      ? 'metrics.messages.empty'
                      : 'metrics.messages.emptyChannel'
                  )}
                  className="text-sm"
                />
              </td>
            </tr>
          ) : (
            <>
              <tr>
                <td className="border-b border-border px-5 py-3 align-top font-semibold">
                  {t(
                    onlyTeam || toPeople.length === rows.length
                      ? 'metrics.messages.allMessages'
                      : 'metrics.messages.allToPeople'
                  )}
                </td>
                {showSkipped && <SkippedCell skipped={totals.skipped} />}
                <FunnelCell rate={SENT_SHARE} count={totals.sent} />
                <FunnelCell rate={share(totals.delivered, totals.sent)} count={totals.delivered} />
                {onlyTeam ? (
                  <>
                    <NoStageCell />
                    <NoStageCell />
                    <NoStageCell />
                  </>
                ) : (
                  <>
                    <FunnelCell
                      rate={share(totals.opened, totals.delivered)}
                      count={totals.opened}
                    />
                    <FunnelCell
                      rate={share(totals.clicked, totals.delivered)}
                      count={totals.clicked}
                    />
                    <FunnelCell
                      rate={share(totals.unsubscribed, totals.delivered)}
                      count={totals.unsubscribed}
                    />
                  </>
                )}
              </tr>
              {rows.map(({ row, label }) => {
                // `push`: a push step that reached no device, so it landed on no platform
                const RowGlyph =
                  row.channel === 'push' ? TEMPLATE_ICON.push : channelIcon(row.channel);
                return (
                  /* One send site lands on several channels (a push on iOS and Android): one row each. */
                  <tr
                    key={`${row.nodeId}:${row.template}:${row.channel}`}
                    className="last:[&>td]:border-b-0"
                  >
                    <td className="border-b border-border px-5 py-3 align-top">
                      <span className="flex items-center gap-2">
                        <RowGlyph
                          size={14}
                          strokeWidth={2}
                          aria-hidden
                          className="shrink-0 text-muted"
                        />
                        <Link
                          to="/templates/$key"
                          params={{ key: row.template }}
                          search={{
                            channel: row.channel.startsWith('push') ? 'push' : row.channel,
                          }}
                          className="truncate text-accent-text hover:underline"
                        >
                          {label}
                        </Link>
                      </span>
                    </td>
                    {showSkipped && <SkippedCell skipped={row.skipped} />}
                    <FunnelCell rate={SENT_SHARE} count={row.sent} />
                    <FunnelCell rate={share(row.delivered, row.sent)} count={row.delivered} />
                    {isTeamPost(row) ? (
                      <>
                        <NoStageCell />
                        <NoStageCell />
                        <NoStageCell />
                      </>
                    ) : (
                      <>
                        <FunnelCell rate={share(row.opened, row.delivered)} count={row.opened} />
                        <FunnelCell rate={share(row.clicked, row.delivered)} count={row.clicked} />
                        <FunnelCell
                          rate={share(row.unsubscribed, row.delivered)}
                          count={row.unsubscribed}
                        />
                      </>
                    )}
                  </tr>
                );
              })}
            </>
          )}
        </tbody>
      </table>
    </Panel>
  );
}

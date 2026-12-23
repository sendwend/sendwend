import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { LinkStat } from '../../config';
import { Panel } from './cells';
import { number } from './format';
import { StatsNotice, statsStatus } from './query-state';

/** Top N links; the card grows with its content, so the list has to stop somewhere. */
const LINK_LIMIT = 10;

/** The links people clicked most over the range. */
export function LinksTable({
  links,
  query,
}: {
  links: readonly LinkStat[] | undefined;
  query: UseQueryResult;
}) {
  const { t } = useTranslation();
  const topLinks = [...(links ?? [])].sort((a, b) => b.clicks - a.clicks).slice(0, LINK_LIMIT);
  const linksStatus = statsStatus(query, topLinks.length);

  return (
    <Panel title={t('metrics.links.title')}>
      <table className="w-full table-fixed border-separate border-spacing-0 text-sm">
        <thead>
          <tr className="text-left text-xs font-semibold">
            <th className="border-b border-border px-5 py-2.5">{t('metrics.links.topClicked')}</th>
            <th className="w-40 border-b border-border px-5 py-2.5 text-right">
              {t('metrics.links.totalClicks')}
            </th>
          </tr>
        </thead>
        <tbody>
          {linksStatus !== 'ready' ? (
            <tr>
              <td className="px-5 py-4" colSpan={2}>
                <StatsNotice
                  status={linksStatus}
                  query={query}
                  empty={t('metrics.links.empty')}
                  className="text-sm"
                />
              </td>
            </tr>
          ) : (
            topLinks.map((link) => (
              <tr key={link.url} className="last:[&>td]:border-b-0">
                <td className="truncate border-b border-border px-5 py-2.5" title={link.url}>
                  {link.url}
                </td>
                <td className="border-b border-border px-5 py-2.5 text-right tabular-nums">
                  {number(link.clicks)}
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </Panel>
  );
}

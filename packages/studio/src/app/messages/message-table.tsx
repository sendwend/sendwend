import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useAgo } from '../../components/person-item';
import type { Day } from './group-by-day';
import { ChannelGlyph, Highlight, Recipient, StatusBadge, Title } from './row';

/**
 * The log's rows under their days: a table on a wide screen (the workflow column only on the
 * widest), a list on a narrow one. A row opens the copy.
 */
export function MessageTable({
  days,
  words,
  onOpen,
}: {
  days: readonly Day[];
  /** The searched words, marked where they appear. */
  words: readonly string[];
  onOpen: (id: string) => void;
}) {
  const { i18n, t } = useTranslation();
  const ago = useAgo();
  const clock = (at: string) =>
    new Date(at).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' });
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full table-fixed text-sm">
          <thead className="text-left text-xs text-secondary">
            <tr className="border-b">
              <th className="w-28 py-2 pr-3 pl-5 font-medium">{t('messages.columns.sent')}</th>
              <th className="px-3 py-2 font-medium">{t('messages.columns.message')}</th>
              <th className="w-[26%] px-3 py-2 font-medium">{t('messages.columns.to')}</th>
              <th className="hidden w-48 px-3 py-2 font-medium 2xl:table-cell">
                {t('messages.columns.workflow')}
              </th>
              <th className="w-36 py-2 pr-5 pl-3 text-right font-medium">
                {t('messages.columns.status')}
              </th>
            </tr>
          </thead>
          {days.map((day) => (
            <tbody key={day.key}>
              <tr className="border-b bg-page">
                <th
                  colSpan={4}
                  scope="rowgroup"
                  className="px-5 py-1.5 text-left text-xs font-medium text-secondary"
                >
                  {day.label}
                </th>
                {/* The workflow column, where it shows: a span past it would add a column. */}
                <td aria-hidden className="hidden 2xl:table-cell" />
              </tr>
              {day.entries.map((entry) => (
                <tr
                  key={entry.id}
                  className="cursor-pointer border-b transition-colors last:border-b-0 hover:bg-hover"
                  onClick={() => onOpen(entry.id)}
                >
                  <td
                    className="py-3 pr-3 pl-5 whitespace-nowrap text-secondary tabular-nums"
                    title={`${new Date(entry.at).toLocaleString(i18n.language)} · ${ago(entry.at)}`}
                  >
                    {clock(entry.at)}
                  </td>
                  <td className="px-3 py-3">
                    <Link
                      to="/messages/$id"
                      params={{ id: entry.id }}
                      className="flex min-w-0 items-center gap-2.5 outline-none"
                      title={`${entry.workflowName} · ${entry.template}`}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ChannelGlyph channel={entry.channel} />
                      <Title entry={entry} words={words} />
                    </Link>
                  </td>
                  <td className="px-3 py-3">
                    <Recipient entry={entry} words={words} />
                  </td>
                  <td className="hidden truncate px-3 py-3 text-secondary 2xl:table-cell">
                    <Highlight text={entry.workflowName} words={words} />
                  </td>
                  <td className="py-3 pr-5 pl-3 text-right">
                    <StatusBadge entry={entry} />
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      <div className="md:hidden">
        {days.map((day) => (
          <section key={day.key}>
            <h3 className="border-b bg-page px-4 py-1.5 text-xs font-medium text-secondary">
              {day.label}
            </h3>
            <ul className="divide-y border-b last:border-b-0">
              {day.entries.map((entry) => (
                <li key={entry.id}>
                  <Link
                    to="/messages/$id"
                    params={{ id: entry.id }}
                    className="flex items-start gap-3 px-4 py-3 text-sm hover:bg-hover"
                  >
                    <span className="mt-0.5">
                      <ChannelGlyph channel={entry.channel} />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <Title entry={entry} words={words} />
                      <span className="truncate text-xs text-secondary">
                        {entry.recipient ?? entry.personName ?? entry.person}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <StatusBadge entry={entry} />
                      <span className="text-xs text-secondary tabular-nums">{clock(entry.at)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

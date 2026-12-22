import type { MessageLogEntry } from '../../config';

export interface Day {
  key: string;
  label: string;
  entries: MessageLogEntry[];
}

/** Rows grouped by the local day they were sent, newest first, each under its day's name. */
export function groupByDay(
  rows: readonly MessageLogEntry[],
  names: { today: string; yesterday: string },
  language: string
): Day[] {
  const dayOf = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  const now = new Date();
  const today = dayOf(now);
  const yesterday = dayOf(new Date(now.getTime() - 86_400_000));
  const days: Day[] = [];
  for (const entry of rows) {
    const at = new Date(entry.at);
    const key = dayOf(at);
    let day = days.at(-1);
    if (day?.key !== key) {
      const label =
        key === today
          ? names.today
          : key === yesterday
            ? names.yesterday
            : at.toLocaleDateString(language, {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
              });
      day = { key, label, entries: [] };
      days.push(day);
    }
    day.entries.push(entry);
  }
  return days;
}

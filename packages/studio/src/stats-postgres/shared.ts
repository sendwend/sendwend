import { type JourneyConfig, resolveRuntime } from 'sendwend';
import type { MessageStat } from '../config';

/* Plain helpers the Postgres stats source shares; no connection in them. */

/** The most rows of each kind a person's timeline reads. */
export const TIMELINE_LIMIT = 200;

/** A calendar day `count` days from a `YYYY-MM-DD` one: plain date math, no zone in it. */
export const addDays = (day: string, count: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);

/**
 * An `ilike` pattern for text containing `needle` as typed: `%` and `_` are wildcards there, and
 * unescaped a search for "100%" found everyone with a "100".
 */
export const likeContains = (needle: string): string =>
  `%${needle.replace(/[\\%_]/g, String.raw`\$&`)}%`;

/**
 * The smallest UUID v7 of an instant. Event and message ids carry their row's own time, so a time
 * range reads as a range of the primary key, where `ts` and `sent_at` alone have no index.
 */
export const uuidFloor = (iso: string): string => {
  const hex = Math.max(0, Date.parse(iso)).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-0000-0000-000000000000`;
};

/**
 * The time scale the data was written at: the config's `runtime` entry for `environment`,
 * `production` when none is named. The old default, `development`, read a production database
 * at the fast-forwarded scale and plotted every journey day as minutes.
 */
export function statsTimeScale(config: JourneyConfig, environment = 'production'): number {
  return resolveRuntime(config.runtime, environment).timeScale;
}

/**
 * What the engine records for a step that sent the person nothing (see `MessageStat.skipped`);
 * the queries below spell the same two out.
 */
export const SKIP_REASONS = ['no_device', 'opted_out'] as const;

/**
 * The skips laid on the send site's rows: on its first channel, or on a row of its own when the
 * step sent nothing in the range (a push to people none of whom had a device: channel `push`).
 * The skip rows themselves, all-zero copies, are dropped.
 */
export function withSkips(
  copies: readonly MessageStat[],
  skips: readonly {
    nodeId: string;
    template: string;
    noDevice: number;
    optedOut: number;
    reached: number;
  }[]
): MessageStat[] {
  const site = (row: { nodeId: string; template: string }) => `${row.nodeId}\u0000${row.template}`;
  const bySite = new Map(skips.map((skip) => [site(skip), skip]));
  const rows: MessageStat[] = [];
  const placed = new Set<string>();
  for (const row of copies) {
    const key = site(row);
    const skip = bySite.get(key);
    const empty = row.sent === 0 && row.delivered === 0 && row.unsubscribed === 0;
    // A skip-only row stands for the site only when no channel of it sent anything
    if (empty && copies.some((other) => site(other) === key && other.sent > 0)) continue;
    if (skip !== undefined && !placed.has(key)) {
      placed.add(key);
      const { noDevice, optedOut, reached } = skip;
      rows.push({ ...row, skipped: { noDevice, optedOut, reached } });
    } else if (!empty) rows.push(row);
  }
  return rows;
}

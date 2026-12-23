import type { ConditionIR } from '../ir';
import type { JourneyStore } from './index';

/** Users counted per page. */
const PAGE = 5_000;

/**
 * How many people a broadcast whose audience is `filter` would reach if launched at `now`: every
 * known user it holds for, counted page by page as the sweep reads them (before opt-outs). The
 * host's preview and launch confirm with it; the Studio shows it on a broadcast's page.
 */
export async function countBroadcastAudience(
  store: Pick<JourneyStore, 'listDateCandidates' | 'countDateCandidates'>,
  filter: ConditionIR | undefined,
  now: number
): Promise<number> {
  return (await broadcastAudienceByTimeZone(store, filter, now)).audience;
}

/** The audience, and how many of it are in each `time_zone` (`''`: none, or not a zone). */
export interface AudienceByTimeZone {
  audience: number;
  timeZones: Record<string, number>;
}

const isZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

/** `countBroadcastAudience`, counted per time zone too (the Studio's breakdown). */
export async function broadcastAudienceByTimeZone(
  store: Pick<JourneyStore, 'listDateCandidates' | 'countDateCandidates'>,
  filter: ConditionIR | undefined,
  now: number
): Promise<AudienceByTimeZone> {
  let audience = 0;
  // No prototype: a zone is any string a profile holds
  const timeZones = Object.create(null) as Record<string, number>;
  const known = new Map<string, boolean>();
  // One count in the store when it has one: a page at a time is a query per 5,000 users
  if (store.countDateCandidates !== undefined) {
    const counts = await store.countDateCandidates({ filter, now });
    for (const [raw, count] of Object.entries(counts)) {
      const zone = raw !== '' && isZone(raw) ? raw : '';
      audience += count;
      timeZones[zone] = (timeZones[zone] ?? 0) + count;
    }
    return { audience, timeZones };
  }
  let after: string | undefined;
  for (;;) {
    const page = await store.listDateCandidates({ filter, now, after, limit: PAGE });
    audience += page.length;
    for (const { timeZone } of page) {
      let zone = '';
      if (timeZone !== undefined && timeZone !== '') {
        let valid = known.get(timeZone);
        if (valid === undefined) {
          valid = isZone(timeZone);
          known.set(timeZone, valid);
        }
        if (valid) zone = timeZone;
      }
      timeZones[zone] = (timeZones[zone] ?? 0) + 1;
    }
    if (page.length < PAGE) break;
    const last = page.at(-1)?.subject;
    // A store that ignores `after` would hand back the same page forever
    if (last === undefined || last === after) break;
    after = last;
  }
  return { audience, timeZones };
}

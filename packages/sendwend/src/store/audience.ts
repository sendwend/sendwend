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
  store: Pick<JourneyStore, 'listDateCandidates'>,
  filter: ConditionIR | undefined,
  now: number
): Promise<number> {
  let count = 0;
  let after: string | undefined;
  for (;;) {
    const page = await store.listDateCandidates({ filter, now, after, limit: PAGE });
    count += page.length;
    if (page.length < PAGE) return count;
    const last = page.at(-1)?.subject;
    // A store that ignores `after` would hand back the same page forever
    if (last === undefined || last === after) return count;
    after = last;
  }
}

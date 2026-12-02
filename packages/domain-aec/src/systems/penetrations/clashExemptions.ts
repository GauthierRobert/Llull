/**
 * Clash exemption of covered crossings (FR-SVC-14): only the clash bodies that make up a crossing that is `opened`, or covered by an approved / built provision whose snapshot
 * still contains it, no longer clash with that host. Registered with the clash code (`industrial/clash/clashSources`); a requested provision exempts nothing, and a service
 * crossing the host somewhere else keeps its clashes.
 * @invariant pure; the keys are `<clash body id>|<host element id>`; a legacy pipe / tray box is `<element id>#<box index>` (the index of elementBoxes, as in sources.ts), so only the box that crosses is exempt
 */

import type { CadDocument } from '@core/model/types';
import { findCrossings } from './crossings';

export function coveredCrossingPairs(doc: CadDocument): ReadonlySet<string> {
  if (doc.units !== 'mm') return new Set();
  const pairs = new Set<string>();
  for (const crossing of findCrossings(doc).crossings) {
    if (!crossing.exempt) continue;
    for (const bodyId of crossing.bodyIds) pairs.add(`${bodyId}|${crossing.hostId}`);
  }
  return pairs;
}

/**
 * Clash exemption of covered crossings (FR-SVC-14): a service whose EVERY crossing with a host is opened or provided no longer clashes with that host. Registered with the clash code
 * (`industrial/clash/clashSources`); only evaluated when the document has provisions or the host has an opening, never for a document without crossings.
 * @invariant pure; the keys are `<service run id>|<host element id>`
 */

import type { CadDocument } from '@core/model/types';
import { findCrossings } from './crossings';

export function coveredCrossingPairs(doc: CadDocument): ReadonlySet<string> {
  if (doc.units !== 'mm') return new Set();
  const byPair = new Map<string, boolean>();
  for (const crossing of findCrossings(doc).crossings) {
    const key = `${crossing.sourceId}|${crossing.hostId}`;
    byPair.set(key, (byPair.get(key) ?? true) && crossing.status !== 'unopened');
  }
  return new Set([...byPair].filter(([, covered]) => covered).map(([key]) => key));
}

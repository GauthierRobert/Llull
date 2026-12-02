/** Drops steel connection records whose member or support was deleted (TR-S3P-07 style re-derivation). */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { getSteelConnections, withSteelConnections } from './model';

/** @invariant returns `next` itself, no notes, when the building elements are the same object or no record lost a member (one reference check) */
export function reconcileSteelConnections(
  previous: CadDocument,
  next: CadDocument,
): { readonly document: CadDocument; readonly notes: readonly string[]; readonly affected: readonly string[] } {
  const slice = next.plant?.steelConnections;
  if (slice === undefined || slice.order.length === 0 || getBuilding(previous).elements === getBuilding(next).elements)
    return { document: next, notes: [], affected: [] };
  const elements = getBuilding(next).elements;
  const gone = new Set(
    slice.order.filter((id) => {
      const record = slice.connections[id];
      return record === undefined || !Object.hasOwn(elements, record.memberId) || !Object.hasOwn(elements, record.supportId);
    }),
  );
  if (gone.size === 0) return { document: next, notes: [], affected: [] };
  const document = withSteelConnections(next, {
    ...getSteelConnections(next),
    connections: Object.fromEntries(Object.entries(slice.connections).filter(([id]) => !gone.has(id))),
    order: slice.order.filter((id) => !gone.has(id)),
  });
  return {
    document,
    notes: [`Dropped ${gone.size} steel connection record(s) of deleted members (${[...gone].join(', ')}).`],
    affected: [...gone],
  };
}

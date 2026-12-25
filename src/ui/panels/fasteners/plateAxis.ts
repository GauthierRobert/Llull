// Where a bolt goes through the selected plates by default: the middle of the area they share, along the direction they are stacked in. Pure.

import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { CadDocument, EntityId } from '@core/model/types';

export type BoltDirection = 'x' | 'y' | 'z';

const DIRECTIONS = ['x', 'y', 'z'] as const;

/** Head to nut: the head on the side the user looks from (above for a vertical bolt). */
export const AXIS_OF: Readonly<Record<BoltDirection, readonly [number, number, number]>> = { x: [-1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] };

export function plateAxis(
  doc: CadDocument,
  ids: readonly EntityId[],
): { readonly point: readonly [number, number, number]; readonly direction: BoltDirection } | null {
  const boxes = ids.flatMap((id) => {
    const entity = doc.entities[id];
    return entity === undefined ? [] : [entityBoundsInDoc(doc, entity)];
  });
  if (boxes.length === 0) return null;
  const shared = [0, 1, 2].map((axis) => ({
    from: Math.max(...boxes.map(({ min }) => min[axis] ?? 0)),
    to: Math.min(...boxes.map(({ max }) => max[axis] ?? 0)),
  }));
  const overlap = shared.map(({ from, to }) => to - from);
  // Stacked plates share no thickness: the direction of the least overlap is the one they are stacked in (one plate: its thickness).
  const stacked = overlap.indexOf(Math.min(...overlap));
  const middle = shared.map(({ from, to }) => (from + to) / 2);
  return { point: [middle[0] ?? 0, middle[1] ?? 0, middle[2] ?? 0], direction: DIRECTIONS[stacked] ?? 'z' };
}

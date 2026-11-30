// Pure per-member hiding of tiled links (RV1 §5f). The tiles carry a member id per vertex (the position of the source entity in the link's
// main component `order`); the link's `hiddenEntityIds` (document data, set by `set_link_override`) name entities. This maps one to the other
// and compacts a tile's index list so triangles of hidden members are not drawn. No three.js, no React.

import type { EntityId } from '@core/model/types';

/** The member ids (positions in `order`) of the hidden entities; ids not in `order` are ignored. Empty when nothing is hidden. */
export function hiddenMemberIds(
  order: readonly EntityId[] | undefined,
  hiddenEntityIds: readonly EntityId[] | undefined,
): ReadonlySet<number> {
  const hidden = new Set<number>();
  if (order === undefined || hiddenEntityIds === undefined || hiddenEntityIds.length === 0) return hidden;
  const skip = new Set(hiddenEntityIds);
  order.forEach((id, member) => {
    if (skip.has(id)) hidden.add(member);
  });
  return hidden;
}

/** Stable text of a hidden set (sorted), to detect "nothing changed" without comparing sets. */
export function hiddenKey(hidden: ReadonlySet<number>): string {
  return [...hidden].sort((a, b) => a - b).join(',');
}

/**
 * `indices` without the triangles whose first vertex belongs to a hidden member (the encoder gives every vertex exactly one member, so
 * the three corners of a triangle agree). The same array when nothing is removed; a tile without a member channel is never hideable.
 */
export function compactHiddenTriangles(indices: Uint32Array, members: Uint32Array | undefined, hidden: ReadonlySet<number>): Uint32Array {
  if (members === undefined || hidden.size === 0) return indices;
  let kept = 0;
  const keep = new Uint8Array(indices.length / 3);
  for (let t = 0; t < keep.length; t += 1) {
    if (!hidden.has(members[indices[t * 3] ?? 0] ?? -1)) {
      keep[t] = 1;
      kept += 1;
    }
  }
  if (kept === keep.length) return indices;
  const out = new Uint32Array(kept * 3);
  let at = 0;
  for (let t = 0; t < keep.length; t += 1) {
    if (keep[t] === 1) {
      out[at++] = indices[t * 3] ?? 0;
      out[at++] = indices[t * 3 + 1] ?? 0;
      out[at++] = indices[t * 3 + 2] ?? 0;
    }
  }
  return out;
}

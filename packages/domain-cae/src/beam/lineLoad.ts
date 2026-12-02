/** Consistent nodal shares of a force spread over a whole beam line (an `edgesNear` target on a long edge): the integral of the element shape functions. */

import type { FeMeshArtifact } from '@core/model/analysis';
import type { Vec3 } from '@core/model/vectors';
import { distance3 } from '@lib/vec3';

/**
 * Shares (sum 1) of a uniform line load over the elements of one beam block when `nodes` is exactly the block's node set: B31 gives each end L / 2, B32
 * its ends L / 6 and its mid node 4 L / 6 (L = element length). Null for any other target (the caller splits equally over the target nodes).
 */
export function beamLineWeights(mesh: FeMeshArtifact, nodes: readonly number[]): ReadonlyMap<number, number> | null {
  const position = new Map<number, Vec3>(mesh.nodes.map(([id, x, y, z]) => [id, [x, y, z]]));
  const wanted = new Set(nodes);
  for (const block of mesh.blocks) {
    if (block.type !== 'B31' && block.type !== 'B32') continue;
    const used = new Set(block.elements.flatMap((element) => element.slice(1)));
    if (used.size !== wanted.size || [...used].some((node) => !wanted.has(node))) continue;
    const shares = new Map<number, number>();
    let total = 0;
    for (const [, ...ids] of block.elements) {
      const [first, last] = [ids.at(0), ids.at(-1)];
      const a = first === undefined ? undefined : position.get(first);
      const b = last === undefined ? undefined : position.get(last);
      if (first === undefined || last === undefined || a === undefined || b === undefined) return null;
      const length = distance3(a, b);
      const weights = ids.length === 3 ? [1 / 6, 4 / 6, 1 / 6] : [1 / 2, 1 / 2];
      ids.forEach((id, slot) => {
        const weight = weights.at(slot);
        if (weight !== undefined) shares.set(id, (shares.get(id) ?? 0) + length * weight);
      });
      total += length;
    }
    return total > 0 ? new Map([...shares].map(([id, share]) => [id, share / total])) : null;
  }
  return null;
}

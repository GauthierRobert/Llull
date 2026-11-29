// Pure placement math of a streamed tile set (RV1 §5f): the exploded-view shift of the link instance and the per-tile rebase that keeps
// float32 vertex positions small. The floating origin itself comes from the parent group (Viewport3D offsets it by -renderOrigin), so the
// link group matrix holds `instance.position - renderOrigin` computed in float64 by three.js; only the vertices need rebasing.

import type { Vec3 } from '@core/model/vectors';

/** Link instance position with the active exploded-view offset of the instance added (the shift every other renderer applies). */
export function explodedPosition(position: Vec3, shift: Vec3 | undefined): Vec3 {
  return shift === undefined ? position : [position[0] + shift[0], position[1] + shift[1], position[2] + shift[2]];
}

export interface RebasedTile {
  /** Vertex positions relative to `center`, computed in float64 then stored as float32. */
  readonly positions: Float32Array;
  /** Bounding-box centre in the source frame: the tile mesh's local translation. */
  readonly center: Vec3;
}

/**
 * Subtracts the bounding-box centre from every vertex in float64 (source units may sit 1e6+ from the origin, where float32 steps are
 * coarse and the GPU model-view product cancels badly); the mesh carries the centre as its translation instead.
 */
export function rebaseTilePositions(positions: Float32Array): RebasedTile {
  const count = Math.floor(positions.length / 3);
  if (count === 0) return { positions, center: [0, 0, 0] };
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i * 3 + axis] ?? 0;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  }
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const out = new Float32Array(positions.length);
  for (let i = 0; i < count; i++) {
    out[i * 3] = (positions[i * 3] ?? 0) - center[0];
    out[i * 3 + 1] = (positions[i * 3 + 1] ?? 0) - center[1];
    out[i * 3 + 2] = (positions[i * 3 + 2] ?? 0) - center[2];
  }
  return { positions: out, center };
}

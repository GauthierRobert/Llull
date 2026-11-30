// Pure sizing of the flown-path overlay: the replay marker scales with the path (a hover is millimetres, a transit is metres).

import type { Vec3 } from '@core/model/types';

/** Radius of the replay marker: 2.5 % of the path's largest extent, never below `floor` (document units). */
export function markerRadius(path: readonly Vec3[], floor: number): number {
  if (path.length === 0) return floor;
  const low: [number, number, number] = [Infinity, Infinity, Infinity];
  const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const point of path)
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis] ?? Infinity, point[axis] ?? 0);
      high[axis] = Math.max(high[axis] ?? -Infinity, point[axis] ?? 0);
    }
  const extent = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  return Math.max(extent * 0.025, floor);
}

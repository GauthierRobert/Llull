/** View projections of a drawing (plan, section / elevation from a side, detail): world mm -> (u, v), parts clipped to a window and to a section cut. Pure. */

import type { Vec2, Vec3 } from '@core/model/vectors';
import type { Extent } from '../spaces/volume';
import type { Direction, ViewSpec } from './model';

export interface Projection {
  /** World axis read as the horizontal (u) and vertical (v) of the sheet. */
  readonly uAxis: 0 | 1;
  readonly uSign: 1 | -1;
  readonly vAxis: 1 | 2;
  /** Viewing axis. */
  readonly depthAxis: 0 | 1 | 2;
  /** Sign of the depth side kept by a cut (the model nearer to the viewer than the cut is removed). */
  readonly keep: 1 | -1;
  /** Unit vector from the model to the viewer. */
  readonly viewer: Vec3;
}

/** Plan: east right, north up. South: looking north, east right; north: mirrored x; east: y right; west: -y right (as the piping GA). */
export function projectionOf(view: Pick<ViewSpec, 'view' | 'direction'>): Projection {
  if (view.view === 'plan' || view.view === 'detail') return { uAxis: 0, uSign: 1, vAxis: 1, depthAxis: 2, keep: 1, viewer: [0, 0, 1] };
  const direction: Direction = view.direction ?? 'south';
  switch (direction) {
    case 'south':
      return { uAxis: 0, uSign: 1, vAxis: 2, depthAxis: 1, keep: 1, viewer: [0, -1, 0] };
    case 'north':
      return { uAxis: 0, uSign: -1, vAxis: 2, depthAxis: 1, keep: -1, viewer: [0, 1, 0] };
    case 'east':
      return { uAxis: 1, uSign: 1, vAxis: 2, depthAxis: 0, keep: -1, viewer: [1, 0, 0] };
    case 'west':
      return { uAxis: 1, uSign: -1, vAxis: 2, depthAxis: 0, keep: 1, viewer: [-1, 0, 0] };
  }
}

/** A rectangle in view coordinates (world mm), u0 <= u1 and v0 <= v1. */
export interface Rect {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

export function rectOf(projection: Projection, extent: Extent): Rect {
  const [a, b] = [projection.uSign * extent.min[projection.uAxis], projection.uSign * extent.max[projection.uAxis]];
  return { u0: Math.min(a, b), u1: Math.max(a, b), v0: extent.min[projection.vAxis], v1: extent.max[projection.vAxis] };
}

export const centreOf = (rect: Rect): Vec2 => [(rect.u0 + rect.u1) / 2, (rect.v0 + rect.v1) / 2];

/** `part` on the kept side of a cut at `cutAt` on the depth axis; null when wholly removed. */
export function cutPart(projection: Projection, part: Extent, cutAt: number): Extent | null {
  const axis = projection.depthAxis;
  const min = [...part.min] as [number, number, number];
  const max = [...part.max] as [number, number, number];
  if (projection.keep === 1) min[axis] = Math.max(min[axis], cutAt);
  else max[axis] = Math.min(max[axis], cutAt);
  return max[axis] - min[axis] < 0 ? null : { min, max };
}

/** Standard drawing scale denominators. */
const SCALES = [
  1, 2, 5, 10, 20, 25, 50, 75, 100, 150, 200, 250, 500, 750, 1000, 1500, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000,
] as const;

/** The smallest standard denominator at which `widthMm` x `heightMm` of world fits `cell` paper mm. */
export function fitScale(widthMm: number, heightMm: number, cell: { readonly width: number; readonly height: number }): number {
  const needed = Math.max(widthMm / Math.max(cell.width, 1), heightMm / Math.max(cell.height, 1));
  return SCALES.find((scale) => scale >= needed) ?? (SCALES.at(-1) as number);
}

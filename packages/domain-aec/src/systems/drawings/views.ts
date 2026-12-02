/** What each view of a drawing shows: its world rectangle and the parts of each member inside it (window clip, section cut, detail window, prism polygon). Pure. */

import type { Vec2 } from '@core/model/vectors';
import { pointInPolygon, segmentsIntersect } from '@lib/polygon';
import type { Extent, Volume } from '../spaces/volume';
import type { ViewSpec } from './model';
import { cutPart, projectionOf, rectOf, type Projection, type Rect } from './project';

/** World rectangle of a view (u, v): the window's, or for a detail the detail window cut to the window (a detail never draws outside the volume). */
export function viewRect(window: Extent, spec: ViewSpec, projection: Projection): Rect {
  const whole = rectOf(projection, window);
  if (spec.view === 'detail' && spec.window !== undefined) {
    const [u0, v0] = [Math.max(spec.window.min[0], whole.u0), Math.max(spec.window.min[1], whole.v0)];
    return { u0, v0, u1: Math.max(u0, Math.min(spec.window.max[0], whole.u1)), v1: Math.max(v0, Math.min(spec.window.max[1], whole.v1)) };
  }
  return whole;
}

/** The plan footprint of `part` touches the polygon (a corner inside, a vertex inside, or crossing edges). */
export function footprintHitsPolygon(part: Extent, polygon: readonly Vec2[]): boolean {
  const corners: Vec2[] = [
    [part.min[0], part.min[1]],
    [part.max[0], part.min[1]],
    [part.max[0], part.max[1]],
    [part.min[0], part.max[1]],
  ];
  if (corners.some((corner) => pointInPolygon(corner, polygon))) return true;
  const inRect = (point: Vec2): boolean =>
    point[0] >= part.min[0] && point[0] <= part.max[0] && point[1] >= part.min[1] && point[1] <= part.max[1];
  if (polygon.some(inRect)) return true;
  return polygon.some((from, index) => {
    const to = polygon[(index + 1) % polygon.length] as Vec2;
    return corners.some((corner, at) => segmentsIntersect(from, to, corner, corners[(at + 1) % 4] as Vec2));
  });
}

/** Parts of a member (already clipped to the window) that the view shows. */
export function viewParts(window: Volume, spec: ViewSpec, parts: readonly Extent[]): Extent[] {
  const projection = projectionOf(spec);
  let shown: Extent[] = [...parts];
  if (spec.view === 'section') {
    const axis = projection.depthAxis;
    const cutAt = spec.cutAt ?? (window.min[axis] + window.max[axis]) / 2;
    shown = shown.flatMap((part) => cutPart(projection, part, cutAt) ?? []);
  }
  if (spec.view === 'detail' && spec.window !== undefined) {
    const { min, max } = spec.window;
    shown = shown.flatMap((part): Extent[] => {
      const clipped: Extent = {
        min: [Math.max(part.min[0], min[0]), Math.max(part.min[1], min[1]), part.min[2]],
        max: [Math.min(part.max[0], max[0]), Math.min(part.max[1], max[1]), part.max[2]],
      };
      return clipped.max[0] >= clipped.min[0] && clipped.max[1] >= clipped.min[1] ? [clipped] : [];
    });
  }
  return shown;
}

/** Why a view spec is invalid (a detail needs a window with min below max, other views take none), or null. */
export function viewProblem(spec: ViewSpec): string | null {
  const window = spec.window;
  if (spec.view === 'detail') {
    return window !== undefined && window.min[0] < window.max[0] && window.min[1] < window.max[1]
      ? null
      : 'a detail view needs window { min [x, y], max [x, y] } with min below max on both axes';
  }
  return window === undefined ? null : `a ${spec.view} view takes no window`;
}

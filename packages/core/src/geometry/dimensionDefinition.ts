/**
 * Definition points of a `dimension` entity in world XY, evaluated from the same targets `dimensionDrawing` measures: the extension-line
 * origins, the dimension-line points, the centre / rim of a circle, the vertex and arms of an angle. The DXF `DIMENSION` entity is built
 * from them (`export_dxf`); the construction itself (strokes, text anchor, value) stays in `dimensionDrawing`.
 */

import type { DimensionEntity, Entity, Vec2 } from '../model/types';
import { DEFAULT_DIMENSION_OFFSET } from './dimensionAnnotation';
import { planeToWorld } from './workPlane';

const EPSILON = 1e-9;
/** Default angular arc radius as a fraction of the shorter arm (as `dimensionDrawing`). */
const ANGULAR_ARC_ARM_FRACTION = 0.4;

export type DimensionDefinition =
  /** `angle` = direction of the dimension line (0 horizontal, π/2 vertical for linear; the measured direction for aligned). */
  | {
      readonly type: 'linear' | 'aligned';
      readonly origin1: Vec2;
      readonly origin2: Vec2;
      readonly lineStart: Vec2;
      readonly lineEnd: Vec2;
      readonly angle: number;
    }
  /** `rim` is where the leader meets the circle, `far` the opposite point (the centre side for a radius). */
  | { readonly type: 'radial' | 'diameter'; readonly center: Vec2; readonly rim: Vec2; readonly far: Vec2; readonly radius: number }
  /** Two lines (`threePoint` false: vertex -> first, vertex -> second) or a vertex with two arm points; `arc` is a point on the dimension arc. */
  | {
      readonly type: 'angular';
      readonly threePoint: boolean;
      readonly vertex: Vec2;
      readonly first: Vec2;
      readonly second: Vec2;
      readonly arc: Vec2;
    };

type Target = Entity | null | undefined;
type Locatable = Extract<Entity, { kind: 'line' | 'point' }>;
type Radial = Extract<Entity, { kind: 'circle' | 'arc' | 'ellipse' }>;
type LineEntity = Extract<Entity, { kind: 'line' }>;

const isLocatable = (e: Target): e is Locatable => e?.kind === 'point' || e?.kind === 'line';
const isRadial = (e: Target): e is Radial => e?.kind === 'circle' || e?.kind === 'arc' || e?.kind === 'ellipse';
const isLine = (e: Target): e is LineEntity => e?.kind === 'line';

const toWorld = (e: Entity, local: Vec2): Vec2 => {
  const world = planeToWorld(e.position, e.rotation, local);
  return [world[0], world[1]];
};

const centroid = (e: Locatable): Vec2 =>
  e.kind === 'point' ? toWorld(e, [0, 0]) : toWorld(e, [(e.start[0] + e.end[0]) / 2, (e.start[1] + e.end[1]) / 2]);

function linear(a: Vec2, b: Vec2, offset: number, aligned: boolean): DimensionDefinition | null {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(dx, dy);
  if (length < EPSILON) return null;
  if (aligned) {
    const [px, py] = [(-dy / length) * offset, (dx / length) * offset];
    return {
      type: 'aligned',
      origin1: a,
      origin2: b,
      lineStart: [a[0] + px, a[1] + py],
      lineEnd: [b[0] + px, b[1] + py],
      angle: Math.atan2(dy, dx),
    };
  }
  const vertical = Math.abs(dy) > Math.abs(dx);
  const side = vertical ? Math.max(a[0], b[0]) + offset : Math.max(a[1], b[1]) + offset;
  return {
    type: 'linear',
    origin1: a,
    origin2: b,
    lineStart: vertical ? [side, a[1]] : [a[0], side],
    lineEnd: vertical ? [side, b[1]] : [b[0], side],
    angle: vertical ? Math.PI / 2 : 0,
  };
}

function radial(ref: Radial, offset: number, diameter: boolean): DimensionDefinition {
  const [cx, cy] = toWorld(ref, ref.center);
  const radius = ref.kind === 'ellipse' ? ref.radiusX : ref.radius;
  const angle = offset > 0 && offset < Math.PI * 2 ? offset : Math.PI / 4;
  const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
  return {
    type: diameter ? 'diameter' : 'radial',
    center: [cx, cy],
    rim: [cx + ux * radius, cy + uy * radius],
    far: diameter ? [cx - ux * radius, cy - uy * radius] : [cx, cy],
    radius,
  };
}

/** The minor arc between the arms seen from `vertex`: its radius and a point on it at the middle angle. */
function angular(vertex: Vec2, first: Vec2, second: Vec2, offset: number, threePoint: boolean): DimensionDefinition {
  const angleA = Math.atan2(first[1] - vertex[1], first[0] - vertex[0]);
  const angleB = Math.atan2(second[1] - vertex[1], second[0] - vertex[0]);
  let sweep = angleB - angleA;
  if (sweep < 0) sweep += Math.PI * 2;
  const swapped = sweep > Math.PI;
  const startAngle = swapped ? angleB : angleA;
  const minorSweep = swapped ? Math.PI * 2 - sweep : sweep;
  const shorterArm = Math.min(
    Math.hypot(first[0] - vertex[0], first[1] - vertex[1]),
    Math.hypot(second[0] - vertex[0], second[1] - vertex[1]),
  );
  const radius =
    offset > 0 && offset !== DEFAULT_DIMENSION_OFFSET ? offset : Math.max(DEFAULT_DIMENSION_OFFSET, shorterArm * ANGULAR_ARC_ARM_FRACTION);
  const mid = startAngle + minorSweep / 2;
  return {
    type: 'angular',
    threePoint,
    vertex,
    first,
    second,
    arc: [vertex[0] + Math.cos(mid) * radius, vertex[1] + Math.sin(mid) * radius],
  };
}

/** Vertex (intersection of the two infinite lines) and the far end of each line, or null for parallel lines. */
function lineCorner(first: LineEntity, second: LineEntity): [Vec2, Vec2, Vec2] | null {
  const [p, p2] = [toWorld(first, first.start), toWorld(first, first.end)];
  const [q, q2] = [toWorld(second, second.start), toWorld(second, second.end)];
  const [rx, ry] = [p2[0] - p[0], p2[1] - p[1]];
  const [sx, sy] = [q2[0] - q[0], q2[1] - q[1]];
  const cross = rx * sy - ry * sx;
  if (Math.abs(cross) < EPSILON * Math.hypot(rx, ry) * Math.hypot(sx, sy) || Math.hypot(rx, ry) < EPSILON) return null;
  const t = ((q[0] - p[0]) * sy - (q[1] - p[1]) * sx) / cross;
  const vertex: Vec2 = [p[0] + t * rx, p[1] + t * ry];
  const far = (a: Vec2, b: Vec2): Vec2 =>
    Math.hypot(a[0] - vertex[0], a[1] - vertex[1]) >= Math.hypot(b[0] - vertex[0], b[1] - vertex[1]) ? a : b;
  return [vertex, far(p, p2), far(q, q2)];
}

/**
 * The definition points of one dimension over its evaluated `targets` (`resolveDimensionTargets`), with the same placement rules as
 * `dimensionDrawing`; null when the targets do not make that dimension (same cases as `dimensionDrawing`) or a linear / aligned pair coincides.
 * @failure missing or wrong-kind targets, parallel angular lines, coincident linear points -> null
 */
export function dimensionDefinition(
  kind: DimensionEntity['dimensionKind'],
  targets: ReadonlyArray<Target>,
  offset: number,
): DimensionDefinition | null {
  const [first, second, third] = targets;
  switch (kind) {
    case 'linear':
    case 'aligned':
      return isLocatable(first) && isLocatable(second) ? linear(centroid(first), centroid(second), offset, kind === 'aligned') : null;
    case 'radial':
    case 'diameter':
      return isRadial(first) ? radial(first, offset, kind === 'diameter') : null;
    case 'angular': {
      if (third === undefined && isLine(first) && isLine(second)) {
        const corner = lineCorner(first, second);
        return corner === null ? null : angular(corner[0], corner[1], corner[2], offset, false);
      }
      return isLocatable(first) && isLocatable(second) && isLocatable(third)
        ? angular(centroid(first), centroid(second), centroid(third), offset, true)
        : null;
    }
  }
}

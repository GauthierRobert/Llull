/**
 * Geometry of a mitred bend (FR-S3P-20): the centreline polygon of its cuts and the real body, straight segments cut along the bisector planes. The tangent points T0 / T1 lie on the radius R
 * about the arc centre; cut i (1..N) lies at polar angle (i - 1/2) x delta and radius R / cos(delta / 2), delta = turn / N; segment j runs in direction t cos(j delta) - r0 sin(j delta)
 * (r0 = unit vector from the arc centre to T0, t = travel direction at T0).
 */

import type { MeshData, Vec3 } from '@core/model/types';
import type { RoutedPart } from '@aec/plant/types';
import { appendAll } from '@lib/appendAll';
import { add3, cross3, dot3, len3, scale3, sub3 } from '@lib/vec3';

export interface MitrePolygon {
  /** Centreline vertices: T0, the N cuts, T1. */
  readonly vertices: readonly Vec3[];
  /** Direction of segment j (j = 0..N), unit. */
  readonly directions: readonly Vec3[];
  /** Radial unit vector at the tangent point of segment j (the outward normal of the segment). */
  readonly normals: readonly Vec3[];
  readonly joints: number;
}

const unit = (v: Vec3): Vec3 => {
  const length = len3(v);
  return length > 0 ? scale3(v, 1 / length) : [0, 0, 0];
};

/** The polygon of a mitre part (one `elbow` with `mitreJoints`), or null when it has none. */
export function mitrePolygon(part: RoutedPart): MitrePolygon | null {
  const joints = part.dims['mitreJoints'];
  const [from, to] = part.ports;
  const [radius, turn, centre] = [part.radius, part.angleDeg, part.centre];
  if (joints === undefined || from === undefined || to === undefined || radius === undefined || turn === undefined || centre === undefined)
    return null;
  const travel = scale3(from.direction, -1);
  const inward = unit(sub3(to.direction, scale3(travel, dot3(to.direction, travel))));
  if (len3(inward) === 0) return null;
  const half = Math.tan((turn * Math.PI) / 360) * radius;
  const start = sub3(centre, scale3(travel, half));
  const arcCentre = add3(start, scale3(inward, radius));
  const r0 = unit(sub3(start, arcCentre));
  const delta = (turn * Math.PI) / 180 / joints;
  const radial = (angle: number): Vec3 => add3(scale3(r0, Math.cos(angle)), scale3(travel, Math.sin(angle)));
  const vertices: Vec3[] = [add3(arcCentre, scale3(r0, radius))];
  for (let i = 1; i <= joints; i++) vertices.push(add3(arcCentre, scale3(radial((i - 0.5) * delta), radius / Math.cos(delta / 2))));
  vertices.push(add3(arcCentre, scale3(radial(joints * delta), radius)));
  const directions = Array.from({ length: joints + 1 }, (_, j) =>
    add3(scale3(travel, Math.cos(j * delta)), scale3(r0, -Math.sin(j * delta))),
  );
  const normals = Array.from({ length: joints + 1 }, (_, j) => radial(j * delta));
  return { vertices, directions, normals, joints };
}

const SIDES = 16;

/**
 * The closed mesh of the mitred pipe: a ring of `SIDES` points at every vertex, in the plane of the bisector of the two segment directions there (the cut) and stretched by
 * 1 / cos(half deflection) in the bend plane, lofted from ring to ring, with end caps; outward normals.
 */
export function mitreMesh(polygon: MitrePolygon, outsideDiameter: number): MeshData {
  const { vertices, directions } = polygon;
  const radius = outsideDiameter / 2;
  const bendNormal = unit(cross3(directions[0] as Vec3, directions[directions.length - 1] as Vec3));
  const positions: number[] = [];
  vertices.forEach((vertex, i) => {
    const before = directions[Math.max(0, i - 1)] as Vec3;
    const after = directions[Math.min(directions.length - 1, i)] as Vec3;
    const axis = unit(add3(before, after));
    const stretch = 1 / Math.max(dot3(unit(before), axis), 1e-6);
    const inPlane = unit(cross3(bendNormal, axis));
    for (let k = 0; k < SIDES; k++) {
      const angle = (2 * Math.PI * k) / SIDES;
      const offset = add3(
        scale3(inPlane, radius * Math.cos(angle) * (i === 0 || i === vertices.length - 1 ? 1 : stretch)),
        scale3(bendNormal, radius * Math.sin(angle)),
      );
      appendAll(positions, add3(vertex, offset));
    }
  });
  const indices: number[] = [];
  for (let i = 0; i + 1 < vertices.length; i++)
    for (let k = 0; k < SIDES; k++) {
      const [a, a1] = [i * SIDES + k, i * SIDES + ((k + 1) % SIDES)];
      const [b, b1] = [(i + 1) * SIDES + k, (i + 1) * SIDES + ((k + 1) % SIDES)];
      indices.push(a, a1, b1, a, b1, b);
    }
  const last = (vertices.length - 1) * SIDES;
  for (let k = 1; k + 1 < SIDES; k++) indices.push(0, k + 1, k, last, last + k, last + k + 1);
  return { positions, indices };
}

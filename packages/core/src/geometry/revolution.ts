/**
 * Shared surface-of-revolution sampling (export, render, viewport all consume this). Sweep starts at +X, counter-clockwise; dominant axis
 * component picks the frame (Z: radial XY / axial Z, Y: radial XZ / axial Y, X: radial YZ / axial X).
 */

import type { Vec3 } from '../model/types';
import { elementAt } from '../lib/elementAt';

/** The world axis a revolution actually spins about: the dominant component of `axis`, sign ignored. */
export function revolutionAxisIndex(axis: Vec3): 0 | 1 | 2 {
  const [absX, absY, absZ] = axis.map(Math.abs) as [number, number, number];
  if (absZ >= absX && absZ >= absY) return 2;
  return absY >= absX ? 1 : 0;
}

type RevolutionProfile = ReadonlyArray<readonly [number, number]>;
type RevolutionArgs = [profile: RevolutionProfile, axis: Vec3, angle: number, segments: number, origin?: Vec3];

/** Profile points closer to the axis than this lie on it (their ring collapses to one point). */
const ON_AXIS = 1e-9;

/** Twice the signed area of the (radial, axial) profile: negative = clockwise, the winding whose side faces point outward. */
function profileArea2(profile: RevolutionProfile): number {
  let sum = 0;
  profile.forEach(([r, a], i) => {
    const [r2, a2] = elementAt(profile, (i + 1) % profile.length);
    sum += r * a2 - r2 * a;
  });
  return sum;
}

/**
 * @invariant profile.length < 3 -> []
 * @invariant the profile is read clockwise in (radial, axial): a counter-clockwise profile is reversed first, so either winding gives outward faces
 * @invariant a profile point with radial <= 1e-9 is on the axis: its ring is ONE vertex (radial snapped to 0); a profile edge with one end on the axis
 *   gives a triangle fan, an edge with both ends on the axis gives no face. No polygon repeats a vertex or has zero area
 * @invariant side faces: one quad [A_i, A_j, B_j, B_i] per profile edge per segment, then (partial sweep only, angle < 2*PI - 1e-6) start
 *   cap (reversed ring 0) and end cap (last ring); about Y (a left-handed radial frame) every polygon is reversed, so faces point outward
 *   (positive signed volume) about every axis
 * @param origin added to every vertex (entity position); [0,0,0] for the local frame
 */
export function revolutionPolygons(...[rawProfile, axis, angle, segments, origin = [0, 0, 0]]: RevolutionArgs): Vec3[][] {
  if (rawProfile.length < 3) return [];
  const oriented = profileArea2(rawProfile) > 0 ? [...rawProfile].reverse() : rawProfile;
  const profile = oriented.map(([r, a]): readonly [number, number] => [Math.abs(r) <= ON_AXIS ? 0 : r, a]);
  const [px, py, pz] = origin;
  const axial = revolutionAxisIndex(axis);
  const toWorld = (r: number, a: number, theta: number): Vec3 => {
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    if (axial === 2) return [px + r * cosT, py + r * sinT, pz + a];
    if (axial === 1) return [px + r * cosT, py + a, pz + r * sinT];
    return [px + a, py + r * cosT, pz + r * sinT];
  };
  const n = profile.length;
  const isFull = angle >= 2 * Math.PI - 1e-6;
  const ringCount = isFull ? segments : segments + 1;
  const rings: Vec3[][] = [];
  for (let s = 0; s < ringCount; s++) {
    const theta = (angle * s) / segments;
    rings.push(profile.map(([r, a]) => toWorld(r, a, theta)));
  }
  const polygons: Vec3[][] = [];
  for (let s = 0; s < segments; s++) {
    const ringA = elementAt(rings, s);
    const ringB = elementAt(rings, (s + 1) % ringCount);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const iOnAxis = elementAt(profile, i)[0] === 0;
      const jOnAxis = elementAt(profile, j)[0] === 0;
      if (iOnAxis && jOnAxis) continue;
      if (iOnAxis) polygons.push([elementAt(ringA, i), elementAt(ringA, j), elementAt(ringB, j)]);
      else if (jOnAxis) polygons.push([elementAt(ringA, i), elementAt(ringA, j), elementAt(ringB, i)]);
      else polygons.push([elementAt(ringA, i), elementAt(ringA, j), elementAt(ringB, j), elementAt(ringB, i)]);
    }
  }
  if (!isFull) {
    polygons.push([...elementAt(rings, 0)].reverse());
    polygons.push([...elementAt(rings, segments)]);
  }
  // The Y frame (radial x = r cos, radial z = r sin, axial y) is left-handed (x × z = -y): same surface, faces reversed to point outward.
  return axial === 1 ? polygons.map((polygon) => polygon.reverse()) : polygons;
}

/**
 * Fan-triangulates each polygon of `revolutionPolygons` (v0,vi,vi+1). Triangles are flat xyz triples: [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...].
 */
export function revolutionTriangles(...args: RevolutionArgs): Array<readonly [Vec3, Vec3, Vec3]> {
  const triangles: Array<readonly [Vec3, Vec3, Vec3]> = [];
  for (const polygon of revolutionPolygons(...args)) {
    for (let i = 1; i + 1 < polygon.length; i++) triangles.push([elementAt(polygon, 0), elementAt(polygon, i), elementAt(polygon, i + 1)]);
  }
  return triangles;
}

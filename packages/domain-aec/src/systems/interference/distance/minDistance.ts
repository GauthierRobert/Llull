/**
 * Minimum distance between two bodies: the triangle-triangle closest points through the geometry query engine (the native llull-bvh engine when the host installed it,
 * else the TypeScript `meshBvh`), plus the containment test the surface query cannot make (a body wholly inside the other has no surface contact but distance 0).
 * @invariant distance 0 = the bodies touch, cross or one lies inside the other; the witness points then are a contact point of both (the same point)
 */

import type { Vec3 } from '@core/model/types';
import type { GeometryQueryEngine } from '@core/geometry/geometryQueries';
import type { OrientedBox } from '../../../industrial/clash/clashBoxes';
import type { DistanceBody } from './bodies';

/** Distance (document units) at or below which two bodies count as touching: a numerical tolerance of the triangle kernel, not a design limit. */
export const CONTACT_EPSILON = 1e-9;
/** Pairs of (sample point, box) the containment test visits at most; a larger pair skips it and says so. */
const MAX_CONTAINMENT_TESTS = 4_000_000;
/** Most surface crossings one parity test counts before it gives up (a body with more is not a plant solid). */
const MAX_PARITY_HITS = 4096;
/** Ray direction of the parity test: off every axis so it rarely grazes an edge. */
const PARITY_DIRECTION: Vec3 = [0.577350269, 0.577350271, 0.577350268];

export interface MinDistance {
  readonly distance: number;
  readonly pointA: Vec3;
  readonly pointB: Vec3;
  /** Which body lies inside the other when they do not touch at the surface. */
  readonly contained: 'a_in_b' | 'b_in_a' | null;
  /** False when the containment test was skipped for size. */
  readonly containmentChecked: boolean;
  readonly engine: string;
}

function insideBox(point: Vec3, box: OrientedBox): boolean {
  for (let axis = 0; axis < 3; axis++) {
    const along = box.axes[axis] as Vec3;
    const d = (point[0] - box.center[0]) * along[0] + (point[1] - box.center[1]) * along[1] + (point[2] - box.center[2]) * along[2];
    if (Math.abs(d) > (box.half[axis] as number) + CONTACT_EPSILON) return false;
  }
  return true;
}

/** The first of `points` inside the closed mesh body `of`: parity of the surface crossings along a ray, all points cast together one round at a time (each round charged to the budget). */
function firstInsideMesh(
  engine: GeometryQueryEngine,
  points: readonly Vec3[],
  of: DistanceBody,
  budget: { left: number },
): Vec3 | null | 'skipped' {
  let active = points.map((point) => ({ point, origin: point, hits: 0 }));
  const inside: Vec3[] = [];
  for (let round = 0; round < MAX_PARITY_HITS && active.length > 0; round++) {
    if (active.length > budget.left) return 'skipped';
    budget.left -= active.length;
    const hits = engine.rayCastBatch(
      of.mesh,
      active.map((entry) => ({ origin: entry.origin, direction: PARITY_DIRECTION, tMin: 1e-9 })),
      Infinity,
    );
    const next: typeof active = [];
    active.forEach((entry, k) => {
      const hit = hits[k];
      if (hit === null || hit === undefined) {
        if (entry.hits % 2 === 1) inside.push(entry.point);
      } else next.push({ ...entry, origin: hit.point, hits: entry.hits + 1 });
    });
    active = next;
  }
  return points.find((point) => inside.includes(point)) ?? null;
}

/** A sample of `inner` inside `outer`, null when none is (or `outer` has no inside: an open mesh), 'skipped' when the pair is too large to test. */
function contains(
  engine: GeometryQueryEngine,
  outer: DistanceBody,
  inner: DistanceBody,
  budget: { left: number },
): Vec3 | null | 'skipped' {
  if (!outer.closed) return 'skipped';
  if (outer.boxes !== undefined) {
    const cost = inner.samples.length * outer.boxes.length;
    if (cost > budget.left) return 'skipped';
    budget.left -= cost;
    return inner.samples.find((sample) => (outer.boxes ?? []).some((box) => insideBox(sample, box))) ?? null;
  }
  return firstInsideMesh(engine, inner.samples, outer, budget);
}

/** The minimum distance between `a` and `b`, or null when a mesh is empty. */
export function minDistance(engine: GeometryQueryEngine, a: DistanceBody, b: DistanceBody): MinDistance | null {
  const hit = engine.placedDistanceBatch([a.mesh, b.mesh], [{ a: 0, b: 1, placement: null, maxDistance: Infinity }])[0];
  if (hit === null || hit === undefined) return null;
  const surface = {
    distance: hit.distance <= CONTACT_EPSILON ? 0 : hit.distance,
    pointA: hit.pointA,
    pointB: hit.pointB,
    engine: engine.provenance.engine,
  };
  if (surface.distance === 0) return { ...surface, contained: null, containmentChecked: true };
  const budget = { left: MAX_CONTAINMENT_TESTS };
  const aInB = contains(engine, b, a, budget);
  if (aInB !== null && aInB !== 'skipped')
    return { ...surface, distance: 0, pointA: aInB, pointB: aInB, contained: 'a_in_b', containmentChecked: true };
  const bInA = contains(engine, a, b, budget);
  if (bInA !== null && bInA !== 'skipped')
    return { ...surface, distance: 0, pointA: bInA, pointB: bInA, contained: 'b_in_a', containmentChecked: true };
  return { ...surface, contained: null, containmentChecked: aInB !== 'skipped' && bInA !== 'skipped' };
}

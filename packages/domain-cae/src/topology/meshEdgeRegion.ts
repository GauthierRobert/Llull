/**
 * Elements along the feature edge of a part nearest to a point (UNSTRUCTURED_SPEC §16): the elements with at least two corner nodes on that edge.
 */

// @invariant feature-edge: a straight edge between two display facets whose normals differ by more than FEATURE_ANGLE_DEG; collinear connected segments form one edge
// @invariant bounded: the nearest feature edge must lie within EDGE_REACH_EDGES median element edges of the point
// @invariant refusals: an edge that continues smoothly into another feature segment (a curved edge) and a point equally near two different edges are refused by name
import type { Triangle } from '@core/geometry/triangleQueries';
import type { Vec3 } from '@core/model/types';
import { cross3, distance3, dot3, normalize3, sub3 } from '@lib/vec3';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { quantizedKey } from '@lib/quantize';

/** Dihedral angle (degrees between facet normals) above which a facet edge is a feature edge. */
const FEATURE_ANGLE_DEG = 35;
/** Largest distance of the point from the nearest feature edge, in median element edges. */
export const EDGE_REACH_EDGES = 3;
const VERTEX_UNIT = 1e-6;
/** Relative distance (to the entity's extent) within which a point lies on an edge. */
const ON_EDGE = 1e-6;
/** Relative distance difference below which two edges are equally near. */
const TIE = 1e-3;

type Segment = readonly [Vec3, Vec3];

const normalOf = ([a, b, c]: Triangle): Vec3 => normalize3(cross3(sub3(b, a), sub3(c, a)));
const directionOf = ([p, q]: Segment): Vec3 => normalize3(sub3(q, p));

function distanceToSegment(point: Vec3, [p, q]: Segment): number {
  const along = sub3(q, p);
  const length2 = dot3(along, along);
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, dot3(sub3(point, p), along) / length2));
  return distance3(point, [p[0] + t * along[0], p[1] + t * along[1], p[2] + t * along[2]]);
}

const distanceToLine = (point: Vec3, origin: Vec3, direction: Vec3): number => {
  const offset = sub3(point, origin);
  const t = dot3(offset, direction);
  return distance3(offset, [t * direction[0], t * direction[1], t * direction[2]]);
};

/** Facet edges shared by two facets at a dihedral angle above the feature threshold. */
function featureSegments(triangles: readonly Triangle[]): Segment[] {
  const owners = new Map<string, { segment: Segment; facets: number[] }>();
  triangles.forEach((triangle, index) => {
    for (let i = 0; i < 3; i += 1) {
      const p = triangle[i] as Vec3;
      const q = triangle[(i + 1) % 3] as Vec3;
      const [kp, kq] = [quantizedKey(p, VERTEX_UNIT), quantizedKey(q, VERTEX_UNIT)];
      const key = kp < kq ? `${kp}|${kq}` : `${kq}|${kp}`;
      const known = owners.get(key);
      if (known === undefined) owners.set(key, { segment: [p, q], facets: [index] });
      else known.facets.push(index);
    }
  });
  const limit = Math.cos((FEATURE_ANGLE_DEG * Math.PI) / 180);
  return [...owners.values()]
    .filter(
      ({ facets }) =>
        facets.length >= 2 &&
        facets.some((other) => dot3(normalOf(triangles[facets[0] as number] as Triangle), normalOf(triangles[other] as Triangle)) < limit),
    )
    .map(({ segment }) => segment);
}

/** Segments collinear with `first` and connected to it through shared endpoints. */
function straightRun(segments: readonly Segment[], first: Segment, tolerance: number): Segment[] {
  const origin = first[0];
  const direction = directionOf(first);
  const collinear = segments.filter((segment) => segment.every((end) => distanceToLine(end, origin, direction) <= tolerance));
  const run = new Set<Segment>([first]);
  for (let grew = true; grew; ) {
    grew = false;
    const ends = new Set([...run].flatMap((segment) => segment.map((end) => quantizedKey(end, VERTEX_UNIT))));
    for (const segment of collinear)
      if (!run.has(segment) && segment.some((end) => ends.has(quantizedKey(end, VERTEX_UNIT)))) {
        run.add(segment);
        grew = true;
      }
  }
  return [...run];
}

/** Whether a feature segment outside `run` leaves an end of it at a small turning angle (the run is a piece of a curved edge). */
function continuesSmoothly(segments: readonly Segment[], run: readonly Segment[], tolerance: number): boolean {
  const direction = directionOf(run[0] as Segment);
  const inRun = new Set(run);
  const turnLimit = Math.cos((FEATURE_ANGLE_DEG * Math.PI) / 180);
  const ends = new Set(run.flatMap((segment) => segment.map((end) => quantizedKey(end, VERTEX_UNIT))));
  return segments.some((segment) => {
    if (inRun.has(segment) || !segment.some((end) => ends.has(quantizedKey(end, VERTEX_UNIT)))) return false;
    const cosine = Math.abs(dot3(directionOf(segment), direction));
    return cosine > turnLimit && !segment.every((end) => distanceToLine(end, run[0]?.[0] as Vec3, direction) <= tolerance);
  });
}

export interface FeatureEdge {
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** Parameter range of the edge along `direction` from `origin`. */
  readonly range: readonly [number, number];
  readonly tolerance: number;
}

/**
 * The straight feature edge nearest to `point`, or an explanation.
 * @failure no feature edge / farther than `reach` / curved / equally near another edge -> string
 */
export function nearestFeatureEdge(triangles: readonly Triangle[], point: Vec3, reach: number, scale: number): FeatureEdge | string {
  const segments = featureSegments(triangles);
  const distances = segments.map((segment) => distanceToSegment(point, segment));
  const least = distances.reduce((best, value) => Math.min(best, value), Infinity);
  const index = distances.indexOf(least);
  if (index < 0) return 'the entity has no feature edge (an edge between two facets more than 35 degrees apart)';
  if (least > reach) return `the nearest feature edge is ${least} from [${point.join(', ')}] (limit ${reach})`;
  const tolerance = ON_EDGE * scale;
  const run = straightRun(segments, segments[index] as Segment, tolerance);
  if (continuesSmoothly(segments, run, tolerance))
    return `edgesNear [${point.join(', ')}] is on a curved edge: edgesNear is straight-edge-only on a mesh study (use pointsNear or an entity / box region)`;
  const inRun = new Set(run);
  const origin = (segments[index] as Segment)[0];
  const direction = directionOf(segments[index] as Segment);
  const rival = segments.some(
    (segment, other) =>
      !inRun.has(segment) &&
      (distances[other] as number) - least <= TIE * scale &&
      !segment.every((end) => distanceToLine(end, origin, direction) <= tolerance),
  );
  if (rival) return `edgesNear [${point.join(', ')}] is equally near two feature edges (a corner): move it onto one edge`;
  const along = run.flatMap((segment) => segment.map((end) => dot3(sub3(end, origin), direction)));
  return { origin, direction, range: [minOf(along), maxOf(along)], tolerance };
}

/** Whether `position` lies on `edge`. */
export function onFeatureEdge(edge: FeatureEdge, position: Vec3): boolean {
  const t = dot3(sub3(position, edge.origin), edge.direction);
  return (
    t >= edge.range[0] - edge.tolerance &&
    t <= edge.range[1] + edge.tolerance &&
    distanceToLine(position, edge.origin, edge.direction) <= edge.tolerance
  );
}

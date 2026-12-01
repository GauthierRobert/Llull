/**
 * Elements along the feature edge of a part nearest to a point (UNSTRUCTURED_SPEC §16): the elements with at least two corner nodes on that edge.
 */

// @invariant feature-edge: a straight edge between two display facets whose normals differ by more than FEATURE_ANGLE_DEG; collinear connected segments form one edge
// @invariant bounded: the nearest feature edge must lie within EDGE_REACH_EDGES median element edges of the point
// @invariant curved-edge: a tessellation chord of a curved edge selects the chain of feature segments joined at a turning angle below FEATURE_ANGLE_DEG; mesh corners within `chordTolerance` of the chain are on it
// @invariant refusals: a point equally near two different edges (or chains) is refused by name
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

/** Facet edges shared by two facets at a dihedral angle above the feature threshold (zero-area facets are skipped). */
export function featureSegments(triangles: readonly Triangle[], scale: number): Segment[] {
  const owners = new Map<string, { segment: Segment; facets: number[] }>();
  const degenerate = 1e-12 * scale * scale;
  triangles.forEach((triangle, index) => {
    const [a, b, c] = triangle;
    const area = cross3(sub3(b, a), sub3(c, a));
    if (Math.sqrt(dot3(area, area)) < degenerate) return;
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

const keyOf = (end: Vec3): string => quantizedKey(end, VERTEX_UNIT);

/** Endpoint key -> indices of the segments that end there. */
function adjacency(segments: readonly Segment[]): Map<string, number[]> {
  const byEnd = new Map<string, number[]>();
  segments.forEach((segment, index) => {
    for (const end of segment) byEnd.set(keyOf(end), [...(byEnd.get(keyOf(end)) ?? []), index]);
  });
  return byEnd;
}

/** Indices of the segments collinear with `first` and connected to it through shared endpoints. */
function straightRun(
  segments: readonly Segment[],
  byEnd: ReadonlyMap<string, readonly number[]>,
  first: number,
  tolerance: number,
): number[] {
  const seed = segments[first] as Segment;
  const [origin, direction] = [seed[0], directionOf(seed)];
  const run = new Set<number>([first]);
  const queue = [first];
  while (queue.length > 0) {
    const current = segments[queue.shift() as number] as Segment;
    for (const end of current)
      for (const next of byEnd.get(keyOf(end)) ?? [])
        if (!run.has(next) && (segments[next] as Segment).every((point) => distanceToLine(point, origin, direction) <= tolerance)) {
          run.add(next);
          queue.push(next);
        }
  }
  return [...run];
}

export interface FeatureChain {
  readonly segments: readonly Segment[];
  readonly tolerance: number;
  /** Box of the chain grown by `tolerance`: [low, high]. */
  readonly box: readonly [Vec3, Vec3];
}

/** Indices of the feature segments joined to `first` through shared endpoints at a turning angle below the feature threshold. */
function smoothChain(segments: readonly Segment[], byEnd: ReadonlyMap<string, readonly number[]>, first: number): Set<number> {
  const limit = Math.cos((FEATURE_ANGLE_DEG * Math.PI) / 180);
  const chain = new Set<number>([first]);
  const queue = [first];
  while (queue.length > 0) {
    const current = segments[queue.shift() as number] as Segment;
    for (let side = 0; side < 2; side += 1) {
      const [end, back] = [current[side] as Vec3, current[1 - side] as Vec3];
      for (const next of byEnd.get(keyOf(end)) ?? []) {
        const candidate = segments[next] as Segment;
        const far = keyOf(candidate[0]) === keyOf(end) ? candidate[1] : candidate[0];
        if (!chain.has(next) && dot3(normalize3(sub3(end, back)), normalize3(sub3(far, end))) > limit) {
          chain.add(next);
          queue.push(next);
        }
      }
    }
  }
  return chain;
}

/** The smooth chain through segment `index`, or an explanation when the point is equally near a segment outside it. */
function curvedChain(
  segments: readonly Segment[],
  byEnd: ReadonlyMap<string, readonly number[]>,
  distances: readonly number[],
  index: number,
  point: Vec3,
  limits: { readonly tolerance: number; readonly chordTolerance?: number; readonly scale: number },
): FeatureChain | string {
  const chain = smoothChain(segments, byEnd, index);
  const least = distances[index] as number;
  if (distances.some((distance, other) => !chain.has(other) && distance - least <= TIE * limits.scale))
    return `edgesNear [${point.join(', ')}] is equally near two feature edges: move it closer to one`;
  const members = [...chain].map((member) => segments[member] as Segment);
  const tolerance = limits.chordTolerance ?? limits.tolerance;
  const ends = members.flat();
  const bound = (pick: (values: readonly number[]) => number, sign: number): Vec3 => {
    const [x, y, z] = [0, 1, 2].map((k) => pick(ends.map((end) => end[k] as number)) + sign * tolerance);
    return [x as number, y as number, z as number];
  };
  return { segments: members, tolerance, box: [bound(minOf, -1), bound(maxOf, 1)] };
}

/**
 * Whether the run is a tessellation chord of a curved edge: a non-collinear feature segment leaves an end of it at a turning angle below the
 * feature threshold and the run is no longer than twice that segment (a long straight edge running tangentially into a fillet is not curved).
 */
function isChord(
  segments: readonly Segment[],
  byEnd: ReadonlyMap<string, readonly number[]>,
  run: readonly number[],
  line: FeatureLine,
): boolean {
  const inRun = new Set(run);
  const turnLimit = Math.cos((FEATURE_ANGLE_DEG * Math.PI) / 180);
  const runLength = line.range[1] - line.range[0];
  return run.some((member) =>
    (segments[member] as Segment).some((end) =>
      (byEnd.get(keyOf(end)) ?? []).some((index) => {
        if (inRun.has(index)) return false;
        const segment = segments[index] as Segment;
        const cosine = Math.abs(dot3(directionOf(segment), line.direction));
        return cosine > turnLimit && runLength <= 2 * distance3(segment[0], segment[1]);
      }),
    ),
  );
}

interface FeatureLine {
  readonly origin: Vec3;
  readonly direction: Vec3;
  readonly range: [number, number];
}

export interface FeatureEdge {
  readonly origin: Vec3;
  readonly direction: Vec3;
  /** Parameter range of the edge along `direction` from `origin`. */
  readonly range: readonly [number, number];
  readonly tolerance: number;
}

/** The line through the extreme endpoints of the run. */
function lineOf(segments: readonly Segment[], run: readonly number[], seed: Segment): FeatureLine {
  const base = directionOf(seed);
  const ends = run.flatMap((index) => segments[index] as Segment);
  const along = ends.map((end) => dot3(sub3(end, seed[0]), base));
  const near = ends[along.indexOf(minOf(along))] as Vec3;
  const far = ends[along.indexOf(maxOf(along))] as Vec3;
  const direction = distance3(near, far) > 0 ? normalize3(sub3(far, near)) : base;
  return { origin: near, direction, range: [0, distance3(near, far)] };
}

/**
 * The straight feature edge of `segments` nearest to `point`, or an explanation.
 * @param tolerance distance within which a point lies on the edge line
 * @failure no feature edge / farther than `reach` / equally near two edges -> string
 */
export function nearestFeatureEdge(
  segments: readonly Segment[],
  point: Vec3,
  limits: { readonly reach: number; readonly tolerance: number; readonly chordTolerance?: number; readonly scale: number },
): FeatureEdge | FeatureChain | string {
  const { reach, tolerance, scale } = limits;
  const distances = segments.map((segment) => distanceToSegment(point, segment));
  const least = distances.reduce((best, value) => Math.min(best, value), Infinity);
  const index = distances.indexOf(least);
  if (index < 0) return 'the entity has no feature edge (an edge between two faces more than 35 degrees apart)';
  if (least > reach) return `the nearest feature edge is ${least} from [${point.join(', ')}] (limit ${reach})`;
  const byEnd = adjacency(segments);
  const run = straightRun(segments, byEnd, index, tolerance);
  const line = lineOf(segments, run, segments[index] as Segment);
  if (isChord(segments, byEnd, run, line)) return curvedChain(segments, byEnd, distances, index, point, limits);
  const inRun = new Set(run);
  const rival = segments.some(
    (segment, other) =>
      !inRun.has(other) &&
      (distances[other] as number) - least <= TIE * scale &&
      !segment.every((end) => distanceToLine(end, line.origin, line.direction) <= tolerance),
  );
  if (rival) return `edgesNear [${point.join(', ')}] is equally near two feature edges: move it closer to one`;
  return { origin: line.origin, direction: line.direction, range: line.range, tolerance };
}

/** Whether `position` lies on `edge`. */
export function onFeatureEdge(edge: FeatureEdge | FeatureChain, position: Vec3): boolean {
  if ('segments' in edge)
    return (
      [0, 1, 2].every(
        (k) => (position[k] as number) >= (edge.box[0][k] as number) && (position[k] as number) <= (edge.box[1][k] as number),
      ) && edge.segments.some((segment) => distanceToSegment(position, segment) <= edge.tolerance)
    );
  const t = dot3(sub3(position, edge.origin), edge.direction);
  return (
    t >= edge.range[0] - edge.tolerance &&
    t <= edge.range[1] + edge.tolerance &&
    distanceToLine(position, edge.origin, edge.direction) <= edge.tolerance
  );
}

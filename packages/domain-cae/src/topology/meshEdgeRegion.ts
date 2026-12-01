/**
 * Elements along the feature edge of a part nearest to a point (UNSTRUCTURED_SPEC §16): the elements with at least two corner nodes on that edge.
 */

// @invariant feature-edge: a straight edge between two display facets whose normals differ by more than FEATURE_ANGLE_DEG; collinear connected segments form one edge
// @invariant bounded: the nearest feature edge must lie within EDGE_REACH_EDGES median element edges of the point
// @invariant curved-edge: a tessellation chord of a curved edge selects the chain of feature segments joined at a turning angle below FEATURE_ANGLE_DEG; each segment has its own chord error (L / 2) x tan((turn a + turn b) / 4) plus a margin, a turn dropped where the neighbour turns more at its far end (a straight side tangent to an arc); a mesh edge is a corner PAIR within one tolerance of the chain running within FEATURE_ANGLE_DEG of the nearest segment; a pair across the chain or along it between 1 x and 2 x tolerance makes the edge ambiguous (refused)
// @invariant refusals: a point equally near two different edges (or chains) is refused by name
import type { Triangle } from '@core/geometry/triangleQueries';
import type { Vec3 } from '@core/model/types';
import { cross3, distance3, dot3, normalize3, sub3 } from '@lib/vec3';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { quantizedKey } from '@lib/quantize';
import { boxGrid, boxOfPoints } from './meshGrid';

/** Dihedral angle (degrees between facet normals) above which a facet edge is a feature edge. */
const FEATURE_ANGLE_DEG = 35;
/** Largest distance of the point from the nearest feature edge, in median element edges. */
export const EDGE_REACH_EDGES = 3;
const VERTEX_UNIT = 1e-6;
/** Relative distance difference below which two edges are equally near. */
const TIE = 1e-3;
/** Smallest turning angle (radians) between a tight straight run and its neighbour that reads as a curve rather than noise on a straight edge. */
const MIN_CHORD_TURN = 2e-3;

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

interface ChainMeasure {
  /** Distance to the nearest chain segment over that segment's own tolerance (1 = on the chain, up to 2 = ambiguous). */
  readonly ratio: number;
  /** Unit direction of that segment. */
  readonly direction: Vec3;
}

export interface FeatureChain {
  /** The nearest chain segment within twice its tolerance of `position`, or null. */
  readonly measure: (position: Vec3) => ChainMeasure | null;
}

interface Joint {
  readonly next: number;
  readonly turn: number;
}

/**
 * Feature segments joined to `first` through shared endpoints at a turning angle below the feature threshold, each with its own chord error
 * (L / 2) x tan((a + b) / 4), a and b the turns at its two ends. A turn at an end is dropped when the neighbour there turns at least a third more at its
 * other end (turn <= 0.75 x that): the segment is then a straight run tangent to the curve (a stadium side), not a chord of it.
 */
function smoothChain(
  segments: readonly Segment[],
  byEnd: ReadonlyMap<string, readonly number[]>,
  first: number,
): ReadonlyMap<number, number> {
  const limit = Math.cos((FEATURE_ANGLE_DEG * Math.PI) / 180);
  const joints = new Map<number, [Joint[], Joint[]]>([[first, [[], []]]]);
  const queue = [first];
  for (let head = 0; head < queue.length; head += 1) {
    const [at, current] = [queue[head] as number, segments[queue[head] as number] as Segment];
    for (let side = 0; side < 2; side += 1) {
      const [end, back] = [current[side] as Vec3, current[1 - side] as Vec3];
      for (const next of byEnd.get(keyOf(end)) ?? []) {
        const candidate = segments[next] as Segment;
        const far = keyOf(candidate[0]) === keyOf(end) ? candidate[1] : candidate[0];
        const cosine = dot3(normalize3(sub3(end, back)), normalize3(sub3(far, end)));
        if (next === at || cosine <= limit) continue;
        ((joints.get(at) as [Joint[], Joint[]])[side] as Joint[]).push({ next, turn: Math.acos(Math.min(1, cosine)) });
        if (!joints.has(next)) {
          joints.set(next, [[], []]);
          queue.push(next);
        }
      }
    }
  }
  const turnAt = (member: number, side: number): number =>
    maxOf([0, ...((joints.get(member) as [Joint[], Joint[]])[side] as Joint[]).map((joint) => joint.turn)]);
  const sideOf = (member: number, end: Vec3): number => (keyOf((segments[member] as Segment)[0]) === keyOf(end) ? 0 : 1);
  const sagitta = new Map<number, number>();
  for (const [member, sides] of joints) {
    const segment = segments[member] as Segment;
    const turns = sides.map((list, side) => {
      const widest = list.reduce<Joint | null>((best, joint) => (best === null || joint.turn > best.turn ? joint : best), null);
      if (widest === null) return 0;
      const beyond = turnAt(widest.next, 1 - sideOf(widest.next, segment[side] as Vec3));
      return beyond > 0 && widest.turn <= 0.75 * beyond ? 0 : widest.turn;
    });
    sagitta.set(member, (distance3(segment[0], segment[1]) / 2) * Math.tan(((turns[0] as number) + (turns[1] as number)) / 4));
  }
  return sagitta;
}

/** The smooth chain through segment `index`, or an explanation when the point is equally near a segment outside it. */
function curvedChain(
  segments: readonly Segment[],
  byEnd: ReadonlyMap<string, readonly number[]>,
  distances: readonly number[],
  index: number,
  point: Vec3,
  limits: { readonly tolerance: number; readonly scale: number },
): FeatureChain | string {
  const sagitta = smoothChain(segments, byEnd, index);
  const least = distances[index] as number;
  if (distances.some((distance, other) => !sagitta.has(other) && distance - least <= TIE * limits.scale))
    return `edgesNear [${point.join(', ')}] is equally near two feature edges: move it closer to one`;
  const members = [...sagitta].map(([member, error]) => ({ segment: segments[member] as Segment, tolerance: error + limits.tolerance }));
  const widest = maxOf(members.map((member) => member.tolerance));
  const longest = maxOf(members.map((member) => distance3(member.segment[0], member.segment[1])));
  const candidates = boxGrid(members, (member) => boxOfPoints(member.segment), 2 * widest, Math.max(4 * widest, longest / 2));
  const measure = (position: Vec3): ChainMeasure | null => {
    let best: ChainMeasure | null = null;
    for (const { segment, tolerance } of candidates(position)) {
      const ratio = distanceToSegment(position, segment) / tolerance;
      if (ratio <= 2 && (best === null || ratio < best.ratio)) best = { ratio, direction: directionOf(segment) };
    }
    return best;
  };
  return { measure };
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
  minTurn = 0,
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
        return cosine > turnLimit && (minTurn === 0 || cosine < Math.cos(minTurn)) && runLength <= 2 * distance3(segment[0], segment[1]);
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
 * The feature edge of `segments` nearest to `point` (a straight line, or the smooth chain of a curved edge), or an explanation.
 * @param limits.tolerance distance within which a point lies on a straight edge line; the margin added to the chord error of a curved chain
 * @failure no feature edge / farther than `reach` / equally near two edges -> string
 */
export function nearestFeatureEdge(
  segments: readonly Segment[],
  point: Vec3,
  limits: { readonly reach: number; readonly tolerance: number; readonly scale: number },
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
  // a very finely tessellated curve is swallowed by the loose run: a tight run of it is still a chord (turning of at least MIN_CHORD_TURN)
  const seed = segments[index] as Segment;
  const tight = Math.min(tolerance, Math.max(1e-6 * scale, 1e-4 * distance3(seed[0], seed[1])));
  if (tight < tolerance) {
    const tightRun = straightRun(segments, byEnd, index, tight);
    if (isChord(segments, byEnd, tightRun, lineOf(segments, tightRun, seed), MIN_CHORD_TURN))
      return curvedChain(segments, byEnd, distances, index, point, limits);
  }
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

/** Whether `position` lies on the straight `edge`. */
export function onFeatureEdge(edge: FeatureEdge, position: Vec3): boolean {
  const t = dot3(sub3(position, edge.origin), edge.direction);
  return (
    t >= edge.range[0] - edge.tolerance &&
    t <= edge.range[1] + edge.tolerance &&
    distanceToLine(position, edge.origin, edge.direction) <= edge.tolerance
  );
}

/**
 * Elements with a mesh edge along `chain` (two corners within one tolerance of the chain, the corner pair running within the feature angle of the nearest chain
 * segment). `ambiguous` when another element has such a pair within twice the tolerance, or two corners across the chain that close (a mesh layer the display
 * tessellation cannot separate from the edge).
 */
export function elementsOnChain(
  chain: FeatureChain,
  elements: readonly number[],
  corners: (element: number) => readonly number[],
  position: (node: number) => Vec3,
): { readonly found: number[]; readonly ambiguous: boolean } {
  const known = new Map<number, ChainMeasure | null>();
  const measureOf = (node: number): ChainMeasure | null => {
    if (!known.has(node)) known.set(node, chain.measure(position(node)));
    return known.get(node) ?? null;
  };
  const limit = Math.cos((FEATURE_ANGLE_DEG * Math.PI) / 180);
  const found: number[] = [];
  let ambiguous = false;
  for (const element of elements) {
    const nodes = corners(element);
    let state: 'none' | 'band' | 'on' = 'none';
    for (let i = 0; i < nodes.length; i += 1)
      for (let j = i + 1; j < nodes.length; j += 1) {
        const [a, b] = [measureOf(nodes[i] as number), measureOf(nodes[j] as number)];
        if (a === null || b === null) continue;
        const along = Math.abs(dot3(normalize3(sub3(position(nodes[j] as number), position(nodes[i] as number))), a.direction)) > limit;
        if (!along) ambiguous = true;
        else if (Math.max(a.ratio, b.ratio) <= 1) state = 'on';
        else if (state === 'none') state = 'band';
      }
    if (state === 'on') found.push(element);
    else if (state === 'band') ambiguous = true;
  }
  return { found, ambiguous };
}

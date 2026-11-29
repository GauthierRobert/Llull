/** Planar arrangement of line segments: intersection splitting, vertex merging within a tolerance, and the undirected edge list. Pure. */

import type { Vec2 } from '../model/vectors';
import { projectOntoSegment } from '../lib/polygon';

/** One straight piece of linework; `owner` identifies the entity it came from. */
export interface PlanarSegment {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly owner: number;
}

interface PlanarEdge {
  readonly u: number;
  readonly v: number;
  readonly owner: number;
}

export interface PlanarGraph {
  readonly vertices: Vec2[];
  readonly edges: PlanarEdge[];
}

interface Split {
  readonly segment: number;
  readonly t: number;
}

const pointAt = (segment: PlanarSegment, t: number): Vec2 => [
  segment.a[0] + t * (segment.b[0] - segment.a[0]),
  segment.a[1] + t * (segment.b[1] - segment.a[1]),
];

const boxOverlap = (a: PlanarSegment, b: PlanarSegment, tolerance: number): boolean =>
  Math.min(a.a[0], a.b[0]) <= Math.max(b.a[0], b.b[0]) + tolerance &&
  Math.min(b.a[0], b.b[0]) <= Math.max(a.a[0], a.b[0]) + tolerance &&
  Math.min(a.a[1], a.b[1]) <= Math.max(b.a[1], b.b[1]) + tolerance &&
  Math.min(b.a[1], b.b[1]) <= Math.max(a.a[1], a.b[1]) + tolerance;

/** Parameters on `i` where `j` touches or crosses it: endpoints of `j` within `tolerance` of `i`, and the proper crossing point. */
function touchParameters(i: PlanarSegment, j: PlanarSegment, tolerance: number): number[] {
  const found: number[] = [];
  for (const end of [j.a, j.b]) {
    const hit = projectOntoSegment(end, i.a, i.b);
    if (hit.distance <= tolerance) found.push(hit.t);
  }
  const [rx, ry] = [i.b[0] - i.a[0], i.b[1] - i.a[1]];
  const [sx, sy] = [j.b[0] - j.a[0], j.b[1] - j.a[1]];
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) <= 1e-12 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return found;
  const [qx, qy] = [j.a[0] - i.a[0], j.a[1] - i.a[1]];
  const t = (qx * sy - qy * sx) / denominator;
  const u = (qx * ry - qy * rx) / denominator;
  if (t > 0 && t < 1 && u > 0 && u < 1) found.push(t);
  return found;
}

/** Distinct split points of one call at most (a dense grid or a star of lines has quadratically many). */
export const MAX_SPLIT_POINTS = 50_000;

/**
 * Split parameters (0, 1 and every contact) of each segment, sorted, those closer than `tolerance` along the segment counted once;
 * segments are tested pairwise over a sweep on minimum x.
 * @failure more than MAX_SPLIT_POINTS distinct split points -> null
 */
function splitParameters(segments: readonly PlanarSegment[], tolerance: number): number[][] | null {
  const lengths = segments.map((segment) => Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]));
  const parameters = segments.map((): number[] => [0, 1]);
  const seen = segments.map((_, index): Set<number> => new Set([0, Math.round((lengths[index] as number) / tolerance)]));
  let total = 2 * segments.length;
  const add = (index: number, list: readonly number[]): void => {
    for (const t of list) {
      const key = Math.round((t * (lengths[index] as number)) / tolerance);
      if ((seen[index] as Set<number>).has(key)) continue;
      (seen[index] as Set<number>).add(key);
      (parameters[index] as number[]).push(t);
      total += 1;
    }
  };
  const minX = segments.map((segment) => Math.min(segment.a[0], segment.b[0]));
  const maxX = segments.map((segment) => Math.max(segment.a[0], segment.b[0]));
  const sorted = segments.map((_, index) => index).sort((p, q) => (minX[p] as number) - (minX[q] as number));
  for (let rank = 0; rank < sorted.length; rank++) {
    const i = sorted[rank] as number;
    for (let next = rank + 1; next < sorted.length; next++) {
      const j = sorted[next] as number;
      if ((minX[j] as number) > (maxX[i] as number) + tolerance) break;
      const [first, second] = [segments[i] as PlanarSegment, segments[j] as PlanarSegment];
      if (!boxOverlap(first, second, tolerance)) continue;
      add(i, touchParameters(first, second, tolerance));
      add(j, touchParameters(second, first, tolerance));
      if (total > MAX_SPLIT_POINTS) return null;
    }
  }
  return parameters.map((list) => list.sort((p, q) => p - q));
}

/** Union-find vertex ids of points closer than `tolerance` (grid hashed; merged points keep the first point's coordinates). */
function mergePoints(points: readonly Split[], located: readonly Vec2[], tolerance: number): { ids: number[]; vertices: Vec2[] } {
  const parent = located.map((_, index) => index);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root] as number;
    for (let at = x; parent[at] !== root; ) [parent[at], at] = [root, parent[at] as number];
    return root;
  };
  const cell = Math.max(tolerance, 1e-300);
  const grid = new Map<string, number[]>();
  located.forEach(([x, y], index) => {
    const [cx, cy] = [Math.floor(x / cell), Math.floor(y / cell)];
    // a point joins the first cluster root within tolerance (never chains two clusters); only roots are indexed
    for (let dx = -1; dx <= 1 && parent[index] === index; dx++)
      for (let dy = -1; dy <= 1 && parent[index] === index; dy++)
        for (const root of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const [ox, oy] = located[root] as Vec2;
          if (Math.hypot(ox - x, oy - y) <= tolerance) {
            parent[index] = root;
            break;
          }
        }
    if (parent[index] !== index) return;
    const key = `${cx},${cy}`;
    const cellList = grid.get(key);
    if (cellList === undefined) grid.set(key, [index]);
    else cellList.push(index);
  });
  const vertexOfRoot = new Map<number, number>();
  const vertices: Vec2[] = [];
  const ids = points.map((_, index) => {
    const root = find(index);
    let id = vertexOfRoot.get(root);
    if (id === undefined) {
      id = vertices.length;
      vertexOfRoot.set(root, id);
      vertices.push(located[root] as Vec2);
    }
    return id;
  });
  return { ids, vertices };
}

/**
 * The arrangement of `segments`: every segment cut at each crossing, T-contact, touching end and collinear overlap end; vertices closer than
 * `tolerance` merged; zero-length and duplicate edges dropped (a duplicate keeps the first owner).
 */
export function buildPlanarGraph(segments: readonly PlanarSegment[], tolerance: number): PlanarGraph | null {
  const parameters = splitParameters(segments, tolerance);
  if (parameters === null) return null;
  const splits: Split[] = [];
  const located: Vec2[] = [];
  parameters.forEach((list, segment) => {
    for (const t of list) {
      splits.push({ segment, t });
      located.push(pointAt(segments[segment] as PlanarSegment, t));
    }
  });
  const { ids, vertices } = mergePoints(splits, located, tolerance);
  const edges: PlanarEdge[] = [];
  const seen = new Set<string>();
  let at = 0;
  parameters.forEach((list, segment) => {
    for (let k = 0; k + 1 < list.length; k++) {
      const [u, v] = [ids[at + k] as number, ids[at + k + 1] as number];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (u === v || seen.has(key)) continue;
      seen.add(key);
      edges.push({ u, v, owner: (segments[segment] as PlanarSegment).owner });
    }
    at += list.length;
  });
  return { vertices, edges };
}

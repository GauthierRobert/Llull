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

/** One contact between segments i and j: parameter on i, parameter on j. */
type Contact = readonly [number, number];

/** Contacts of i and j: each endpoint of one within `tolerance` of the other (pairing its end with the projection), and the proper crossing. */
function contactsOf(i: PlanarSegment, j: PlanarSegment, tolerance: number): Contact[] {
  const found: Contact[] = [];
  [j.a, j.b].forEach((end, k) => {
    const hit = projectOntoSegment(end, i.a, i.b);
    if (hit.distance <= tolerance) found.push([hit.t, k]);
  });
  [i.a, i.b].forEach((end, k) => {
    const hit = projectOntoSegment(end, j.a, j.b);
    if (hit.distance <= tolerance) found.push([k, hit.t]);
  });
  const [rx, ry] = [i.b[0] - i.a[0], i.b[1] - i.a[1]];
  const [sx, sy] = [j.b[0] - j.a[0], j.b[1] - j.a[1]];
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) <= 1e-12 * Math.hypot(rx, ry) * Math.hypot(sx, sy)) return found;
  const [qx, qy] = [j.a[0] - i.a[0], j.a[1] - i.a[1]];
  const t = (qx * sy - qy * sx) / denominator;
  const u = (qx * ry - qy * rx) / denominator;
  if (t > 0 && t < 1 && u > 0 && u < 1) found.push([t, u]);
  return found;
}

/** Distinct split points of one call at most (a dense grid or a star of lines has quadratically many). */
export const MAX_SPLIT_POINTS = 50_000;

/** Split points and the contacts that join them: point ids index `points`; `parent` unites the two points of every real contact. */
interface Arrangement {
  readonly points: Split[];
  readonly bySegment: number[][];
  /** Union-find parent of every point: contact pairs are united as they are found (never stored). */
  readonly parent: number[];
}

/**
 * Split points (0, 1 and every contact) of each segment, those closer than `tolerance` along the segment counted once (an alias maps to the kept
 * point), and the contact pairs; segments are tested pairwise over a sweep on minimum x.
 * @failure more than MAX_SPLIT_POINTS distinct split points -> null
 */
function arrange(segments: readonly PlanarSegment[], tolerance: number): Arrangement | null {
  const lengths = segments.map((segment) => Math.hypot(segment.b[0] - segment.a[0], segment.b[1] - segment.a[1]));
  const points: Split[] = [];
  const parent: number[] = [];
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root] as number;
    for (let at = x; parent[at] !== root; ) [parent[at], at] = [root, parent[at] as number];
    return root;
  };
  const bySegment = segments.map((): number[] => []);
  const keyed = segments.map((): Map<number, number> => new Map());
  const pointOf = (index: number, t: number): number => {
    const key = Math.round((t * (lengths[index] as number)) / tolerance);
    const known = (keyed[index] as Map<number, number>).get(key);
    if (known !== undefined) return known;
    points.push({ segment: index, t });
    parent.push(points.length - 1);
    (keyed[index] as Map<number, number>).set(key, points.length - 1);
    (bySegment[index] as number[]).push(points.length - 1);
    return points.length - 1;
  };
  segments.forEach((_, index) => {
    pointOf(index, 0);
    pointOf(index, 1);
  });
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
      for (const [ti, tj] of contactsOf(first, second, tolerance)) {
        const [rp, rq] = [find(pointOf(i, ti)), find(pointOf(j, tj))];
        if (rp !== rq) parent[Math.max(rp, rq)] = Math.min(rp, rq);
      }
      if (points.length > MAX_SPLIT_POINTS) return null;
    }
  }
  return { points, bySegment, parent };
}

/** Vertex of every split point: points are the same vertex only when a contact joined them (no merging of unrelated nearby points). */
function mergeContacts(points: readonly Split[], located: readonly Vec2[], parent: number[]): { ids: number[]; vertices: Vec2[] } {
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root] as number;
    for (let at = x; parent[at] !== root; ) [parent[at], at] = [root, parent[at] as number];
    return root;
  };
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
 * The arrangement of `segments`: every segment cut at each crossing, T-contact, touching end and collinear overlap end; points joined by a contact
 * (an end or crossing within `tolerance`) merged; zero-length and duplicate edges dropped (a duplicate keeps the first owner).
 */
export function buildPlanarGraph(segments: readonly PlanarSegment[], tolerance: number): PlanarGraph | null {
  const arrangement = arrange(segments, tolerance);
  if (arrangement === null) return null;
  const { points, bySegment, parent } = arrangement;
  const located = points.map(({ segment, t }) => pointAt(segments[segment] as PlanarSegment, t));
  const { ids, vertices } = mergeContacts(points, located, parent);
  const edges: PlanarEdge[] = [];
  const seen = new Set<string>();
  bySegment.forEach((list, segment) => {
    const ordered = [...list].sort((p, q) => (points[p] as Split).t - (points[q] as Split).t);
    for (let k = 0; k + 1 < ordered.length; k++) {
      const [u, v] = [ids[ordered[k] as number] as number, ids[ordered[k + 1] as number] as number];
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (u === v || seen.has(key)) continue;
      seen.add(key);
      edges.push({ u, v, owner: (segments[segment] as PlanarSegment).owner });
    }
  });
  return { vertices, edges };
}

/** The face of a planar arrangement of segments that contains a point: smallest enclosing cycle, its holes (inner components). Pure. */

import type { Vec2 } from '../model/vectors';
import { pointInPolygon, projectOntoSegment } from '../lib/polygon';
import { MAX_SPLIT_POINTS, type PlanarGraph, type PlanarSegment, buildPlanarGraph } from './planarGraph';

/** Segments one call considers at most (a circle is tessellated into dozens). */
export const MAX_FACE_SEGMENTS = 6_000;
/** Rounds of bridge / dangling-edge removal before giving up. */
const MAX_ROUNDS = 64;

interface FaceAtPoint {
  readonly outer: Vec2[];
  readonly holes: Vec2[][];
  /** Owners (`PlanarSegment.owner`) of the edges of every returned loop, ascending. */
  readonly owners: number[];
}

export type FaceOutcome =
  | { readonly ok: true; readonly face: FaceAtPoint }
  | { readonly ok: false; readonly code: 'TOO_LARGE' | 'POINT_ON_BOUNDARY' | 'NOT_ENCLOSED' | 'TOO_COMPLEX'; readonly message: string };

interface Cycle {
  readonly vertices: number[];
  readonly area: number;
  readonly component: number;
}

const edgeKey = (u: number, v: number, count: number): number => u * count + v;

const signedArea = (loop: readonly Vec2[]): number =>
  loop.reduce((sum, [x, y], i) => {
    const [nx, ny] = loop[(i + 1) % loop.length] as Vec2;
    return sum + (x * ny - nx * y) / 2;
  }, 0);

type Adjacency = Map<number, number[]>;

function adjacencyOf(graph: PlanarGraph): Adjacency {
  const adjacency: Adjacency = new Map();
  for (const { u, v } of graph.edges) {
    for (const [from, to] of [
      [u, v],
      [v, u],
    ] as const) {
      const list = adjacency.get(from);
      if (list === undefined) adjacency.set(from, [to]);
      else list.push(to);
    }
  }
  return adjacency;
}

/** Removes vertices of degree < 2 repeatedly (edges that bound no face). */
function pruneDangling(adjacency: Adjacency): void {
  const queue = [...adjacency.keys()].filter((v) => (adjacency.get(v) as number[]).length < 2);
  while (queue.length > 0) {
    const v = queue.pop() as number;
    const neighbours = adjacency.get(v);
    if (neighbours === undefined) continue;
    adjacency.delete(v);
    for (const w of neighbours) {
      const rest = (adjacency.get(w) ?? []).filter((x) => x !== v);
      if (!adjacency.has(w)) continue;
      adjacency.set(w, rest);
      if (rest.length < 2) queue.push(w);
    }
  }
}

/** Neighbours of every vertex sorted counter-clockwise by direction. */
function sortedAround(adjacency: Adjacency, vertices: readonly Vec2[]): Adjacency {
  const sorted: Adjacency = new Map();
  for (const [v, neighbours] of adjacency) {
    const [x, y] = vertices[v] as Vec2;
    const angle = (w: number): number => Math.atan2((vertices[w] as Vec2)[1] - y, (vertices[w] as Vec2)[0] - x);
    sorted.set(
      v,
      [...neighbours].sort((a, b) => angle(a) - angle(b)),
    );
  }
  return sorted;
}

/** Faces (left-hand cycles of directed edges); `faceOf` maps a directed edge to its cycle index. */
function traceFaces(around: Adjacency, count: number): { cycles: number[][]; faceOf: Map<number, number> } {
  const faceOf = new Map<number, number>();
  const cycles: number[][] = [];
  for (const [u, neighbours] of around)
    for (const first of neighbours) {
      if (faceOf.has(edgeKey(u, first, count))) continue;
      const cycle: number[] = [];
      let [from, to] = [u, first];
      while (!faceOf.has(edgeKey(from, to, count))) {
        faceOf.set(edgeKey(from, to, count), cycles.length);
        cycle.push(from);
        const ring = around.get(to) as number[];
        const next = ring[(ring.indexOf(from) - 1 + ring.length) % ring.length] as number;
        [from, to] = [to, next];
      }
      cycles.push(cycle);
    }
  return { cycles, faceOf };
}

/** Removes bridges (both sides of an edge on one face) and dangling edges until every edge separates two faces. */
function stripBridges(adjacency: Adjacency, vertices: readonly Vec2[]): { around: Adjacency; cycles: number[][] } | null {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    pruneDangling(adjacency);
    const around = sortedAround(adjacency, vertices);
    const traced = traceFaces(around, vertices.length);
    const bridges: Array<[number, number]> = [];
    for (const [u, neighbours] of around)
      for (const v of neighbours)
        if (u < v && traced.faceOf.get(edgeKey(u, v, vertices.length)) === traced.faceOf.get(edgeKey(v, u, vertices.length)))
          bridges.push([u, v]);
    if (bridges.length === 0) return { around, cycles: traced.cycles };
    for (const [u, v] of bridges) {
      adjacency.set(
        u,
        (adjacency.get(u) ?? []).filter((x) => x !== v),
      );
      adjacency.set(
        v,
        (adjacency.get(v) ?? []).filter((x) => x !== u),
      );
    }
  }
  return null;
}

/** Connected component index of every vertex of `around`. */
function componentsOf(around: Adjacency): Map<number, number> {
  const component = new Map<number, number>();
  let count = 0;
  for (const start of around.keys()) {
    if (component.has(start)) continue;
    const stack = [start];
    component.set(start, count);
    while (stack.length > 0) {
      for (const w of around.get(stack.pop() as number) ?? [])
        if (!component.has(w)) {
          component.set(w, count);
          stack.push(w);
        }
    }
    count += 1;
  }
  return component;
}

/** Drops vertices that continue a straight edge (the cut points where other lines met the boundary). */
function withoutStraightVertices(loop: readonly Vec2[]): Vec2[] {
  const kept = loop.filter((point, i) => {
    const [before, after] = [loop[(i + loop.length - 1) % loop.length] as Vec2, loop[(i + 1) % loop.length] as Vec2];
    const [ax, ay, bx, by] = [point[0] - before[0], point[1] - before[1], after[0] - point[0], after[1] - point[1]];
    const cross = ax * by - ay * bx;
    return !(Math.abs(cross) <= 1e-12 * Math.hypot(ax, ay) * Math.hypot(bx, by) && ax * bx + ay * by > 0);
  });
  return kept.length >= 3 ? kept : [...loop];
}

const distanceToSegments = (point: Vec2, segments: readonly PlanarSegment[]): number =>
  segments.reduce((best, segment) => Math.min(best, projectOntoSegment(point, segment.a, segment.b).distance), Infinity);

/** Cycles of the stripped graph with their signed area (> 0 bounded face, < 0 outer boundary of a component). */
function describeCycles(cycles: readonly number[][], vertices: readonly Vec2[], components: Map<number, number>): Cycle[] {
  return cycles.map((ring) => ({
    vertices: ring,
    area: signedArea(ring.map((v) => vertices[v] as Vec2)),
    component: components.get(ring[0] as number) as number,
  }));
}

/** Holes of `face`: outer boundaries of the components inside it that are not themselves inside a face of another inner component. */
function holesOf(face: Cycle, all: readonly Cycle[], vertices: readonly Vec2[]): Cycle[] {
  const polygon = (cycle: Cycle): Vec2[] => cycle.vertices.map((v) => vertices[v] as Vec2);
  const outline = polygon(face);
  const inside = all.filter(
    (cycle) =>
      cycle.component !== face.component && cycle.area < 0 && pointInPolygon(vertices[cycle.vertices[0] as number] as Vec2, outline),
  );
  const bounded = all.filter((cycle) => cycle.area > 0 && inside.some((hole) => hole.component === cycle.component));
  return inside.filter(
    (hole) =>
      !bounded.some(
        (cycle) => cycle.component !== hole.component && pointInPolygon(vertices[hole.vertices[0] as number] as Vec2, polygon(cycle)),
      ),
  );
}

/**
 * The face of the arrangement of `segments` that contains `point`: its outer loop and, as holes, the outer loops of components inside it.
 * @failure more than MAX_FACE_SEGMENTS segments -> TOO_LARGE; the point within `tolerance` of a segment -> POINT_ON_BOUNDARY; no closed
 *   cycle around the point -> NOT_ENCLOSED; bridge removal does not settle -> TOO_COMPLEX
 */
export function faceAtPoint(segments: readonly PlanarSegment[], point: Vec2, tolerance: number): FaceOutcome {
  if (segments.length > MAX_FACE_SEGMENTS)
    return { ok: false, code: 'TOO_LARGE', message: `${segments.length} line segments (limit ${MAX_FACE_SEGMENTS})` };
  if (distanceToSegments(point, segments) <= tolerance)
    return { ok: false, code: 'POINT_ON_BOUNDARY', message: 'the point lies on a line, so the side to hatch is ambiguous' };
  const graph = buildPlanarGraph(segments, tolerance);
  if (graph === null)
    return { ok: false, code: 'TOO_LARGE', message: `more than ${MAX_SPLIT_POINTS} line crossings (a dense grid or star of lines)` };
  const stripped = stripBridges(adjacencyOf(graph), graph.vertices);
  if (stripped === null) return { ok: false, code: 'TOO_COMPLEX', message: 'the linework is too tangled to resolve into faces' };
  const cycles = describeCycles(stripped.cycles, graph.vertices, componentsOf(stripped.around));
  const polygonOf = (cycle: Cycle): Vec2[] => cycle.vertices.map((v) => graph.vertices[v] as Vec2);
  const enclosing = cycles
    .filter((cycle) => cycle.area > 0 && pointInPolygon(point, polygonOf(cycle)))
    .reduce<Cycle | undefined>((best, cycle) => (best === undefined || cycle.area < best.area ? cycle : best), undefined);
  if (enclosing === undefined) return { ok: false, code: 'NOT_ENCLOSED', message: 'no closed loop of lines surrounds the point' };
  const holes = holesOf(enclosing, cycles, graph.vertices);
  const used = new Set([...enclosing.vertices, ...holes.flatMap((hole) => hole.vertices)]);
  const owners = [...new Set(graph.edges.filter((edge) => used.has(edge.u) && used.has(edge.v)).map((edge) => edge.owner))].sort(
    (a, b) => a - b,
  );
  return {
    ok: true,
    face: {
      outer: withoutStraightVertices(polygonOf(enclosing)),
      holes: holes.map((hole) => withoutStraightVertices(polygonOf(hole))),
      owners,
    },
  };
}

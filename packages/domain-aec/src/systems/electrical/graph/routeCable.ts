/**
 * Routing one cable through the containment graph (TR-ELC-04): each cable end drops straight to the closest point of the closest containment edge
 * whose class accepts the cable (Euclidean distance; ties by edge id), the path then follows the shortest route between the two attach points.
 * A drop is a straight leg (vertical when the containment is directly above or below the end). An attach point inside an edge splits it for this cable only.
 * @failure no compatible edge near an end, or the two attach points in different connected parts -> reason text (ELC_UNROUTABLE)
 */

import type { Vec3 } from '@core/model/vectors';
import { add3, len3, scale3, sub3 } from '@lib/vec3';
import { acceptsClass } from '../rules/ruleSets';
import type { CablePath } from '../model';
import type { ContainmentGraph, GraphEdge } from './containmentGraph';
import { shortestPaths, type Reach } from './shortestPath';

interface Attach {
  readonly edge: GraphEdge;
  readonly t: number;
  readonly point: Vec3;
  readonly dropMm: number;
}

const AT_NODE_MM = 1e-6;

/** Which edges a cable may use and which it prefers (duct bank ways by fill): `salt` changes whenever the answers change, so reach caches are not shared across states. */
export interface EdgeChoice {
  readonly allow: (edge: GraphEdge) => boolean;
  /** Lower first among edges equally close to a cable end. */
  readonly rank: (edge: GraphEdge) => number;
  readonly salt: string;
}

function attachOf(graph: ContainmentGraph, className: string, end: Vec3, choice?: EdgeChoice): Attach | undefined {
  let best: { index: number; t: number; distSq: number; rank: number } | undefined;
  const { bounds } = graph;
  const candidates: number[] = [];
  for (const [edgeClass, indices] of graph.byClass)
    if (acceptsClass(edgeClass, className)) for (const index of indices) candidates.push(index);
  candidates.sort((x, y) => x - y);
  for (const index of candidates) {
    if (choice !== undefined && !choice.allow(graph.edges[index] as GraphEdge)) continue;
    const o = index * 6;
    const gapX = Math.max((bounds[o] as number) - end[0], 0, end[0] - (bounds[o + 3] as number));
    const gapY = Math.max((bounds[o + 1] as number) - end[1], 0, end[1] - (bounds[o + 4] as number));
    const gapZ = Math.max((bounds[o + 2] as number) - end[2], 0, end[2] - (bounds[o + 5] as number));
    if (best !== undefined && gapX * gapX + gapY * gapY + gapZ * gapZ > best.distSq + 1e-12) continue;
    const edge = graph.edges[index] as GraphEdge;
    const [ax, ay, az] = edge.from;
    const [dx, dy, dz] = [edge.to[0] - ax, edge.to[1] - ay, edge.to[2] - az];
    const [ex, ey, ez] = [end[0] - ax, end[1] - ay, end[2] - az];
    const t = Math.max(0, Math.min(1, (ex * dx + ey * dy + ez * dz) / (dx * dx + dy * dy + dz * dz)));
    const [px, py, pz] = [ex - t * dx, ey - t * dy, ez - t * dz];
    const distSq = px * px + py * py + pz * pz;
    const rank = choice === undefined ? 0 : choice.rank(edge);
    if (best === undefined || distSq < best.distSq - 1e-12 || (distSq <= best.distSq + 1e-12 && rank < best.rank))
      best = { index, t, distSq, rank };
  }
  if (best === undefined) return undefined;
  const edge = graph.edges[best.index] as GraphEdge;
  const point = add3(edge.from, scale3(sub3(edge.to, edge.from), best.t));
  return { edge, t: best.t, point, dropMm: len3(sub3(end, point)) };
}

/** Start cost of each end node of the attach edge: 0 at a node, the along-edge distance inside it. */
function seedsOf(attach: Attach): Map<string, number> {
  const { edge, t } = attach;
  const [toA, toB] = [t * edge.lengthMm, (1 - t) * edge.lengthMm];
  const seeds = new Map<string, number>();
  if (toA <= AT_NODE_MM) seeds.set(edge.a, 0);
  else if (toB <= AT_NODE_MM) seeds.set(edge.b, 0);
  else {
    seeds.set(edge.a, toA);
    seeds.set(edge.b, toB);
  }
  return seeds;
}

const samePoint = (a: Vec3, b: Vec3): boolean => len3(sub3(a, b)) <= 1e-6;

function pushPoint(points: Vec3[], point: Vec3): void {
  const last = points.at(-1);
  if (last === undefined || !samePoint(last, point)) points.push(point);
}

/** Reach of one start (cached per class and seeds: many cables leave the same equipment). */
export type ReachCache = Map<string, Reach>;

function reachFrom(graph: ContainmentGraph, className: string, seeds: Map<string, number>, cache: ReachCache, choice?: EdgeChoice): Reach {
  const key = `${choice?.salt ?? ''}|${className}#${[...seeds].map(([node, cost]) => `${node}=${cost}`).join(';')}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  const reach = shortestPaths(graph, seeds, (edge) => acceptsClass(edge.class, className) && (choice === undefined || choice.allow(edge)));
  cache.set(key, reach);
  return reach;
}

/** The path of a cable of `className` from `start` to `end`, or why there is none. */
export function routeCable(
  graph: ContainmentGraph,
  className: string,
  start: Vec3,
  end: Vec3,
  cache: ReachCache,
  choice?: EdgeChoice,
): { readonly ok: true; readonly path: CablePath } | { readonly ok: false; readonly reason: string } {
  const first = attachOf(graph, className, start, choice);
  const last = attachOf(graph, className, end, choice);
  if (first === undefined || last === undefined)
    return {
      ok: false,
      reason: `no containment edge accepts segregation class ${className} (the default matrix lets only equal classes share containment)`,
    };
  const points: Vec3[] = [start];
  pushPoint(points, first.point);
  const edgeIds: string[] = [];
  const interior = (attach: Attach): boolean =>
    attach.t * attach.edge.lengthMm > AT_NODE_MM && (1 - attach.t) * attach.edge.lengthMm > AT_NODE_MM;
  let alongMm: number;
  if (first.edge.id === last.edge.id) {
    alongMm = Math.abs(first.t - last.t) * first.edge.lengthMm;
    if (alongMm > AT_NODE_MM) edgeIds.push(first.edge.id);
  } else {
    const seeds = seedsOf(first);
    const reach = reachFrom(graph, className, seeds, cache, choice);
    let target: { node: string; total: number; tail: number } | undefined;
    for (const [node, tail] of seedsOf(last)) {
      const through = reach.dist.get(node);
      if (through === undefined) continue;
      const total = through + tail;
      if (target === undefined || total < target.total - 1e-9 || (Math.abs(total - target.total) <= 1e-9 && node < target.node))
        target = { node, total, tail };
    }
    if (target === undefined)
      return {
        ok: false,
        reason: `the containment near the start (${first.edge.id}) and near the end (${last.edge.id}) are not connected for class ${className}`,
      };
    const chain: Array<{ node: string; edge?: GraphEdge }> = [];
    for (let node = target.node; ; ) {
      const step = reach.pred.get(node);
      if (step === undefined) {
        chain.push({ node });
        break;
      }
      chain.push({ node, edge: step.edge });
      node = step.from;
    }
    chain.reverse();
    if (interior(first)) edgeIds.push(first.edge.id);
    for (const link of chain) {
      pushPoint(points, graph.nodes.get(link.node) as Vec3);
      if (link.edge !== undefined) edgeIds.push(link.edge.id);
    }
    if (interior(last)) edgeIds.push(last.edge.id);
    alongMm = target.total;
  }
  pushPoint(points, last.point);
  pushPoint(points, end);
  const runIds = [...new Set(edgeIds.map((id) => (graph.byId.get(id) as GraphEdge).runId))];
  return {
    ok: true,
    path: {
      runIds,
      edgeIds,
      points,
      startDropMm: first.dropMm,
      endDropMm: last.dropMm,
      routedLengthMm: first.dropMm + alongMm + last.dropMm,
    },
  };
}

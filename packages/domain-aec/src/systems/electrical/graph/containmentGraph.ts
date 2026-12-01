/**
 * The containment graph (TR-ELC-03), built on demand from the slice (never stored, L8): nodes at run ends, bends and junctions, keyed by class and rounded
 * position (plus run and partition for a partitioned run); one edge per leg and partition (`<runId>/s<leg>/p<partition>`, `s<leg>.<k>` where a tee / cross splits the leg)
 * with its length (corner to corner), class and section. Runs join where their end points coincide within `TOUCH_TOLERANCE_MM` and their classes are equal;
 * a partitioned run (barriers) joins other runs only through cable drops.
 * @invariant deterministic: edges sorted by id; a run that does not derive (broken) contributes no edge
 */

import type { Vec3 } from '@core/model/vectors';
import type { ContainmentRun, ElectricalSlice } from '../model';
import { add3, scale3, sub3 } from '@lib/vec3';
import { legSections } from '../route/legSections';
import { runGeometry, type RunBend, type RunGeometry } from '../route/runGeometry';
import { unitVector } from '../../shared/linearRoute';
import { findJunctions, TOUCH_TOLERANCE_MM, type Junction, type JunctionSet } from './junctions';

/** Two run end points closer than this (mm) are one node. */

export interface GraphEdge {
  readonly id: string;
  readonly runId: string;
  readonly leg: number;
  readonly partition: number;
  readonly a: string;
  readonly b: string;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly lengthMm: number;
  readonly class: string;
}

export interface ContainmentGraph {
  readonly edges: readonly GraphEdge[];
  readonly byId: ReadonlyMap<string, GraphEdge>;
  readonly adjacency: ReadonlyMap<string, readonly GraphEdge[]>;
  /** Node key -> point. */
  readonly nodes: ReadonlyMap<string, Vec3>;
  /** Bend at `<runId>|<corner index>`. */
  readonly bends: ReadonlyMap<string, RunBend>;
  /** Runs that do not derive, with the reason. */
  readonly broken: ReadonlyMap<string, string>;
  readonly geometry: ReadonlyMap<string, RunGeometry>;
  /** Tees, crosses and reducers between runs (the legs they split are split into sub-edges `s<leg>.<k>`). */
  readonly junctions: readonly Junction[];
  /** Run ends joined to exactly one other run end (`<runId>|<start|end>`), with the turn a cable makes there. */
  readonly partners: JunctionSet['partners'];
  /** Axis-aligned box of every edge (minX, minY, minZ, maxX, maxY, maxZ), in `edges` order: the nearest-edge search skips edges whose box is farther than the best so far. */
  readonly bounds: Float64Array;
  /** Indices into `edges` by segregation class. */
  readonly byClass: ReadonlyMap<string, readonly number[]>;
}

const cell = (value: number): string => String(Math.round(value / TOUCH_TOLERANCE_MM));
const pointKey = (point: Vec3): string => `${cell(point[0])},${cell(point[1])},${cell(point[2])}`;

/** Node key: class and rounded position; run-scoped for a partitioned run and for an interior vertex of a run (nothing else may join at a bend corner). */
const nodeKey = (run: ContainmentRun, partition: number, point: Vec3, className: string, vertex: boolean): string =>
  run.barriers.length > 0
    ? `${className}|${run.id}:${partition}|${pointKey(point)}`
    : vertex
      ? `${className}|${run.id}#vertex|${pointKey(point)}`
      : `${className}|${pointKey(point)}`;

/** Number of partitions of a run. */
export const partitionCount = (run: ContainmentRun): number => run.barriers.length + 1;

/** Partition widths across the run width, mm (one entry for an unpartitioned run). */
export function partitionWidths(run: ContainmentRun, leg = 0): number[] {
  const width = legSections(run)[leg]?.widthMm ?? run.widthMm;
  if (width === undefined) return [];
  const edges = [0, ...run.barriers, width];
  return edges.slice(1).map((edge, index) => edge - (edges[index] as number));
}

export function buildGraph(electrical: ElectricalSlice): ContainmentGraph {
  const edges: GraphEdge[] = [];
  const bends = new Map<string, RunBend>();
  const broken = new Map<string, string>();
  const geometry = new Map<string, RunGeometry>();
  const nodes = new Map<string, Vec3>();
  for (const runId of electrical.runOrder) {
    const run = electrical.runs[runId];
    const spec = run === undefined ? undefined : electrical.specs[run.specId];
    if (run === undefined || spec === undefined) {
      broken.set(runId, `ELC_SPEC_UNKNOWN: spec ${run?.specId ?? '?'} is not in the document`);
      continue;
    }
    const derived = runGeometry(run, spec);
    if (!derived.ok) {
      broken.set(runId, `${derived.code}: ${derived.reason}`);
      continue;
    }
    geometry.set(runId, derived);
    for (const bend of derived.bends) bends.set(`${runId}|${bend.index}`, bend);
  }
  const { junctions, splits, partners } = findJunctions(electrical, geometry);
  for (const [runId, derived] of geometry) {
    const run = electrical.runs[runId] as ContainmentRun;
    const vertexKeys = new Set(derived.points.slice(1, -1).map(pointKey));
    for (let partition = 0; partition < partitionCount(run); partition++) {
      const className = run.classes[partition] ?? run.classes[0] ?? 'unknown';
      for (const segment of derived.segments) {
        const cuts = splits.get(`${runId}|${segment.leg}`) ?? [];
        const stops = [0, ...cuts, segment.lengthMm];
        const direction = unitVector(sub3(segment.to, segment.from));
        const at = (along: number): Vec3 =>
          along === 0 ? segment.from : along === segment.lengthMm ? segment.to : add3(segment.from, scale3(direction, along));
        for (let k = 0; k + 1 < stops.length; k++) {
          const [from, to] = [at(stops[k] as number), at(stops[k + 1] as number)];
          const [a, b] = [
            nodeKey(run, partition, from, className, vertexKeys.has(pointKey(from))),
            nodeKey(run, partition, to, className, vertexKeys.has(pointKey(to))),
          ];
          nodes.set(a, from);
          nodes.set(b, to);
          edges.push({
            id: `${runId}/s${segment.leg}${cuts.length === 0 ? '' : `.${k}`}/p${partition}`,
            runId,
            leg: segment.leg,
            partition,
            a,
            b,
            from,
            to,
            lengthMm: (stops[k + 1] as number) - (stops[k] as number),
            class: className,
          });
        }
      }
    }
  }
  edges.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const adjacency = new Map<string, GraphEdge[]>();
  const attach = (key: string, edge: GraphEdge): void => {
    const list = adjacency.get(key);
    if (list === undefined) adjacency.set(key, [edge]);
    else list.push(edge);
  };
  for (const edge of edges) {
    attach(edge.a, edge);
    attach(edge.b, edge);
  }
  const bounds = new Float64Array(edges.length * 6);
  const byClass = new Map<string, number[]>();
  edges.forEach((edge, index) => {
    for (let axis = 0; axis < 3; axis++) {
      bounds[index * 6 + axis] = Math.min(edge.from[axis] as number, edge.to[axis] as number);
      bounds[index * 6 + 3 + axis] = Math.max(edge.from[axis] as number, edge.to[axis] as number);
    }
    const list = byClass.get(edge.class);
    if (list === undefined) byClass.set(edge.class, [index]);
    else list.push(index);
  });
  return {
    edges,
    byId: new Map(edges.map((edge) => [edge.id, edge])),
    adjacency,
    nodes,
    bends,
    broken,
    geometry,
    junctions,
    partners,
    bounds,
    byClass,
  };
}

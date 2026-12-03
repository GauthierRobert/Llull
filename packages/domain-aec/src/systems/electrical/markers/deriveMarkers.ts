/**
 * Cable markers (S3P-ELE-08, FR-ELC-04/05): derived from the stored route of each cable and its marker spec: one at each end, one every `intervalMm` of routed length,
 * one where the route enters each containment run. A pure function of (cables, paths, specs, containment): re-derived by reconcile / restore, never edited by hand.
 * @invariant ids are `<cable id>/<kind>-<ordinal>` (stable under re-derivation); the tag is built from the cable's current tag, never stored
 */

import type { Vec3 } from '@core/model/vectors';
import { buildGraph } from '../graph/containmentGraph';
import { MAX_ELECTRICAL_RECORDS, type CableMarker, type CablePath, type ElectricalSlice, type MarkerKind } from '../model';

const EPSILON_MM = 1e-6;

const lengthOf = (a: Vec3, b: Vec3): number => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/** Cumulative routed distance at each path vertex. */
function cumulative(points: readonly Vec3[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push((out[i - 1] as number) + lengthOf(points[i - 1] as Vec3, points[i] as Vec3));
  return out;
}

/** The point at routed distance `at` along the polyline. */
function pointAt(points: readonly Vec3[], distances: readonly number[], at: number): Vec3 {
  for (let i = 1; i < points.length; i++) {
    const [d0, d1] = [distances[i - 1] as number, distances[i] as number];
    if (at <= d1 + EPSILON_MM) {
      const t = d1 - d0 <= 0 ? 0 : (at - d0) / (d1 - d0);
      const [a, b] = [points[i - 1] as Vec3, points[i] as Vec3];
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    }
  }
  return points.at(-1) ?? [0, 0, 0];
}

const onSegment = (point: Vec3, a: Vec3, b: Vec3): boolean => lengthOf(a, point) + lengthOf(point, b) - lengthOf(a, b) <= 1e-4;

/** Suffix of a marker tag: `F` / `T` for the ends, `M<n>` along the route, `E<n>` at a containment entry. */
export function markerSuffix(marker: Pick<CableMarker, 'kind' | 'side' | 'ordinal'>): string {
  return marker.kind === 'end' ? (marker.side === 'from' ? 'F' : 'T') : `${marker.kind === 'interval' ? 'M' : 'E'}${marker.ordinal}`;
}

export const markerTag = (cableTag: string, marker: Pick<CableMarker, 'kind' | 'side' | 'ordinal'>): string =>
  `${cableTag}-${markerSuffix(marker)}`;

function markersOf(
  cableId: string,
  path: CablePath,
  spec: NonNullable<ElectricalSlice['markerSpecs']>[string],
  graph: ReturnType<typeof buildGraph> | null,
): CableMarker[] {
  const points = path.points;
  if (points.length < 2) return [];
  const distances = cumulative(points);
  const total = distances.at(-1) as number;
  const make = (kind: MarkerKind, ordinal: number, point: Vec3, distanceMm: number, extra: Partial<CableMarker> = {}): CableMarker => ({
    id: `${cableId}/${kind}-${extra.side ?? ordinal}`,
    cableId,
    kind,
    ordinal,
    point,
    distanceMm,
    ...extra,
  });
  const out: CableMarker[] = [];
  if (spec.atEnds) {
    out.push(make('end', 1, points[0] as Vec3, 0, { side: 'from' }));
    out.push(make('end', 2, points.at(-1) as Vec3, total, { side: 'to' }));
  }
  if (spec.intervalMm !== undefined)
    for (let k = 1; k * spec.intervalMm < total - EPSILON_MM; k++)
      out.push(make('interval', k, pointAt(points, distances, k * spec.intervalMm), k * spec.intervalMm));
  if (spec.atTrayEntries && graph !== null) {
    const seen = new Set<string>();
    for (const edgeId of path.edgeIds) {
      const edge = graph.byId.get(edgeId);
      if (edge === undefined || seen.has(edge.runId)) continue;
      seen.add(edge.runId);
      const index = points.findIndex((point) => onSegment(point, edge.from, edge.to));
      if (index >= 0) out.push(make('tray_entry', seen.size, points[index] as Vec3, distances[index] as number, { runId: edge.runId }));
    }
  }
  return out;
}

/** Upper bound of the markers `slice` would derive, computed from the path lengths and specs alone (no marker is built). */
export function markerCountBound(slice: ElectricalSlice): number {
  let total = 0;
  for (const cableId of slice.cableOrder) {
    const spec = Object.hasOwn(slice.markerSpecs ?? {}, cableId) ? slice.markerSpecs?.[cableId] : undefined;
    const path = Object.hasOwn(slice.paths, cableId) ? slice.paths[cableId] : undefined;
    if (spec === undefined || path === undefined) continue;
    const length = cumulative(path.points).at(-1) ?? 0;
    total +=
      (spec.atEnds ? 2 : 0) +
      (spec.intervalMm === undefined ? 0 : Math.floor(length / spec.intervalMm)) +
      (spec.atTrayEntries ? path.edgeIds.length : 0);
  }
  return total;
}

/** The derived markers of the slice, in cable order then distance along the route. */
export function deriveMarkers(slice: ElectricalSlice): { readonly markers: Record<string, CableMarker>; readonly markerOrder: string[] } {
  const specs = slice.markerSpecs ?? {};
  const wantsEntries = Object.values(specs).some((spec) => spec.atTrayEntries);
  const graph = wantsEntries ? buildGraph(slice) : null;
  const markers: Record<string, CableMarker> = {};
  const markerOrder: string[] = [];
  for (const cableId of slice.cableOrder) {
    const spec = Object.hasOwn(specs, cableId) ? specs[cableId] : undefined;
    const path = Object.hasOwn(slice.paths, cableId) ? slice.paths[cableId] : undefined;
    if (spec === undefined || path === undefined) continue;
    const derived = markersOf(cableId, path, spec, graph).sort((a, b) => a.distanceMm - b.distanceMm || a.id.localeCompare(b.id));
    for (const marker of derived) {
      markers[marker.id] = marker;
      markerOrder.push(marker.id);
    }
  }
  return { markers, markerOrder };
}

/** The slice with markers re-derived from its specs, paths and cables (specs of a removed cable dropped); the same object when nothing changes, and when the derived markers would exceed MAX_ELECTRICAL_RECORDS (the commands that can cause it refuse first). */
export function withDerivedMarkers(slice: ElectricalSlice): ElectricalSlice {
  if (slice.markerSpecs === undefined && slice.markers === undefined) return slice;
  const live = Object.fromEntries(Object.entries(slice.markerSpecs ?? {}).filter(([id]) => Object.hasOwn(slice.cables, id)));
  const base: ElectricalSlice = { ...slice, markerSpecs: live };
  if (markerCountBound(base) > MAX_ELECTRICAL_RECORDS) return slice;
  const { markers, markerOrder } = deriveMarkers(base);
  const key = (specs: unknown, found: unknown, order: unknown): string => JSON.stringify([specs, found, order]);
  if (key(slice.markerSpecs ?? {}, slice.markers ?? {}, slice.markerOrder ?? []) === key(live, markers, markerOrder)) return slice;
  return { ...base, markers, markerOrder };
}

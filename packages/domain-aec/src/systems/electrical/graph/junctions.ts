/**
 * Junctions between runs (TR-ELC-01/03): a run end that lies inside a straight segment of another run of the same class is a tee (one end) or a cross (two or
 * more ends at one point). Run ends that meet at one point are classified by count and angle: two collinear ends are a plain joint (a reducer when their sections
 * differ), three ends with a collinear pair a tee, four ends in two collinear pairs a cross; any other meeting (an angle, parallel ends, more than four) is `angle`:
 * a run cannot turn where two runs meet, so it is ELC_NO_FITTING (continue the run with a leg: the spec bend is placed there). A through pair with different
 * sections also gets a reducer. Found geometrically from the derived segments with a grid
 * index, so a run started on another run (`from.run`), ended on it or placed by hand is treated alike. Only unpartitioned runs of equal class and the same
 * family (conduit / tray-like) connect; a partitioned run joins others only through cable drops.
 * @invariant deterministic: junctions sorted by host run id, leg and distance
 */

import type { Vec3 } from '@core/model/vectors';
import { len3, sub3 } from '@lib/vec3';
import { angleBetweenDeg, unitVector } from '../../shared/linearRoute';
import type { ContainmentRun, ElectricalSlice } from '../model';
import { legSections, sameSection, sectionLabel, type LegSection } from '../route/legSections';
import type { RunGeometry } from '../route/runGeometry';

/** A run end this close (mm) to a segment axis, or to another end, touches it. */
export const TOUCH_TOLERANCE_MM = 0.01;
const CELL_MM = 2000;
/** A segment spanning more grid cells than this is tested against every end instead of being indexed. */
const MAX_CELLS = 512;

export interface Junction {
  readonly kind: 'tee' | 'cross' | 'reducer' | 'angle';
  readonly point: Vec3;
  /** The run whose segment is split (tee, cross) or the first run of the pair (reducer). */
  readonly hostRunId: string;
  readonly hostLeg: number;
  /** Distance of the point from the start of the host leg, mm (corner to corner). */
  readonly alongMm: number;
  /** True for a tee / cross inside a segment of the host (the host leg is split there); false for runs meeting end to end. */
  readonly interior: boolean;
  /** Every run at the junction, host first. */
  readonly runIds: readonly string[];
  /** Reducer: the section labels of the runs that meet ("300 mm", "1"), one per run in `runIds` order; empty for a tee / cross. */
  readonly sections: readonly string[];
}

export interface JunctionSet {
  readonly junctions: readonly Junction[];
  /** `<runId>|<leg>` -> ascending distances at which that leg is split by a tee or cross. */
  readonly splits: ReadonlyMap<string, readonly number[]>;
  /** `<runId>|<start|end>` -> the run end it is joined to by a two-run meeting (plain joint, reducer or angle), with the change of direction a cable makes there, degrees. */
  readonly partners: ReadonlyMap<string, { readonly runId: string; readonly end: 'start' | 'end'; readonly turnDeg: number }>;
}

interface RunEnd {
  readonly runId: string;
  readonly which: 'start' | 'end';
  /** Index of the leg that ends here. */
  readonly leg: number;
  /** Unit direction leaving the run end into the run. */
  readonly out: Vec3;
  readonly point: Vec3;
  readonly section: LegSection | undefined;
  readonly run: ContainmentRun;
}

interface Seg {
  readonly runId: string;
  readonly run: ContainmentRun;
  readonly leg: number;
  readonly from: Vec3;
  readonly to: Vec3;
}

const family = (run: ContainmentRun): boolean => run.type === 'conduit';

const opposite = (a: RunEnd, b: RunEnd): boolean => angleBetweenDeg(a.out, b.out) > 179;

/** The collinear pairs of the ends meeting at one point: one pair for two or three ends, two for four; null when the ends do not form one (an angle, parallel ends, more than four). */
function throughPairs(ends: readonly RunEnd[]): Array<[RunEnd, RunEnd]> | null {
  const [a, b, c, d] = ends;
  if (a === undefined || b === undefined) return null;
  if (ends.length === 2) return opposite(a, b) ? [[a, b]] : null;
  if (ends.length === 3 && c !== undefined) {
    for (const [x, y] of [
      [a, b],
      [a, c],
      [b, c],
    ] as const)
      if (opposite(x, y)) return [[x, y]];
    return null;
  }
  if (ends.length === 4 && c !== undefined && d !== undefined) {
    for (const [x, y, u, v] of [
      [a, b, c, d],
      [a, c, b, d],
      [a, d, b, c],
    ] as const)
      if (opposite(x, y) && opposite(u, v))
        return [
          [x, y],
          [u, v],
        ];
  }
  return null;
}

function derivedLegLength(geometry: ReadonlyMap<string, RunGeometry>, end: RunEnd): number {
  const segment = geometry.get(end.runId)?.segments[end.leg];
  return segment === undefined ? 0 : segment.lengthMm;
}
const connects = (a: ContainmentRun, b: ContainmentRun): boolean =>
  a.id !== b.id && a.barriers.length === 0 && b.barriers.length === 0 && a.classes[0] === b.classes[0] && family(a) === family(b);

const cellOf = (value: number): number => Math.floor(value / CELL_MM);
const cellKey = (x: number, y: number, z: number): string => `${x},${y},${z}`;

function indexSegments(segments: readonly Seg[]): { cells: Map<string, Seg[]>; large: Seg[] } {
  const cells = new Map<string, Seg[]>();
  const large: Seg[] = [];
  for (const seg of segments) {
    const lo = seg.from.map((v, i) => cellOf(Math.min(v, seg.to[i] as number) - TOUCH_TOLERANCE_MM));
    const hi = seg.from.map((v, i) => cellOf(Math.max(v, seg.to[i] as number) + TOUCH_TOLERANCE_MM));
    const count = (hi[0] as number) - (lo[0] as number) + 1;
    const total = count * ((hi[1] as number) - (lo[1] as number) + 1) * ((hi[2] as number) - (lo[2] as number) + 1);
    if (total > MAX_CELLS) {
      large.push(seg);
      continue;
    }
    for (let x = lo[0] as number; x <= (hi[0] as number); x++)
      for (let y = lo[1] as number; y <= (hi[1] as number); y++)
        for (let z = lo[2] as number; z <= (hi[2] as number); z++) {
          const key = cellKey(x, y, z);
          const list = cells.get(key);
          if (list === undefined) cells.set(key, [seg]);
          else list.push(seg);
        }
  }
  return { cells, large };
}

/** Distance along the segment (mm) when `point` lies strictly inside it on its axis, else null. */
export function alongInside(from: Vec3, to: Vec3, point: Vec3): number | null {
  const axis = sub3(to, from);
  const length = len3(axis);
  if (!(length > 0)) return null;
  const offset = sub3(point, from);
  const along = (offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]) / length;
  if (!(along > TOUCH_TOLERANCE_MM && along < length - TOUCH_TOLERANCE_MM)) return null;
  const side = len3([
    offset[0] - (axis[0] / length) * along,
    offset[1] - (axis[1] / length) * along,
    offset[2] - (axis[2] / length) * along,
  ]);
  return side <= TOUCH_TOLERANCE_MM ? along : null;
}

/** The segments of every run in `geometry` (any class), with a grid index. */
function segmentsOf(electrical: ElectricalSlice, geometry: ReadonlyMap<string, RunGeometry>): Seg[] {
  const segments: Seg[] = [];
  for (const [runId, derived] of geometry) {
    const run = electrical.runs[runId];
    if (run === undefined) continue;
    for (const segment of derived.segments) segments.push({ runId, run, leg: segment.leg, from: segment.from, to: segment.to });
  }
  return segments;
}

function endsOf(electrical: ElectricalSlice, geometry: ReadonlyMap<string, RunGeometry>): RunEnd[] {
  const ends: RunEnd[] = [];
  for (const [runId, derived] of geometry) {
    const run = electrical.runs[runId];
    if (run === undefined) continue;
    const sections = legSections(run);
    const points = derived.points;
    const last = points.length - 1;
    ends.push({
      runId,
      run,
      which: 'start',
      leg: 0,
      out: unitVector(sub3(points[1] as Vec3, points[0] as Vec3)),
      point: points[0] as Vec3,
      section: sections[0],
    });
    ends.push({
      runId,
      run,
      which: 'end',
      leg: last - 1,
      out: unitVector(sub3(points[last - 1] as Vec3, points[last] as Vec3)),
      point: points[last] as Vec3,
      section: sections.at(-1),
    });
  }
  return ends;
}

/** Segments (of any run but the end's own, any class) the end touches inside them: used for tees and for the open-end check. */
export function touchingSegments(
  index: { cells: Map<string, Seg[]>; large: Seg[] },
  end: { runId: string; point: Vec3 },
): Array<{ seg: Seg; along: number }> {
  const [x, y, z] = end.point.map(cellOf) as [number, number, number];
  const candidates = [...(index.cells.get(cellKey(x, y, z)) ?? []), ...index.large];
  const hits: Array<{ seg: Seg; along: number }> = [];
  for (const seg of candidates) {
    if (seg.runId === end.runId) continue;
    const along = alongInside(seg.from, seg.to, end.point);
    if (along !== null) hits.push({ seg, along });
  }
  return hits;
}

export function segmentIndex(electrical: ElectricalSlice, geometry: ReadonlyMap<string, RunGeometry>): ReturnType<typeof indexSegments> {
  return indexSegments(segmentsOf(electrical, geometry));
}

export const pointKey = (point: Vec3): string => point.map((v) => Math.round(v / TOUCH_TOLERANCE_MM)).join(',');

export function findJunctions(electrical: ElectricalSlice, geometry: ReadonlyMap<string, RunGeometry>): JunctionSet {
  const ends = endsOf(electrical, geometry);
  const index = segmentIndex(electrical, geometry);
  const found = new Map<string, { host: Seg; along: number; point: Vec3; branches: Set<string> }>();
  const onSegment = new Set<string>();
  for (const end of ends) {
    for (const { seg, along } of touchingSegments(index, end)) {
      onSegment.add(`${end.runId}|${pointKey(end.point)}`);
      if (!connects(seg.run, end.run)) continue;
      const key = `${seg.runId}|${seg.leg}|${Math.round(along / TOUCH_TOLERANCE_MM)}`;
      const known = found.get(key);
      if (known === undefined) found.set(key, { host: seg, along, point: end.point, branches: new Set([end.runId]) });
      else known.branches.add(end.runId);
    }
  }
  const junctions: Junction[] = [];
  const vertices = new Map<string, Array<{ runId: string; run: ContainmentRun; index: number }>>();
  for (const [runId, derived] of geometry) {
    const run = electrical.runs[runId] as ContainmentRun;
    derived.points.slice(1, -1).forEach((point, k) => {
      const key = pointKey(point);
      const entry = { runId, run, index: k + 1 };
      const list = vertices.get(key);
      if (list === undefined) vertices.set(key, [entry]);
      else list.push(entry);
    });
  }
  const angled = new Set<string>();
  for (const end of ends)
    for (const vertex of vertices.get(pointKey(end.point)) ?? []) {
      if (vertex.runId === end.runId || !connects(vertex.run, end.run)) continue;
      onSegment.add(`${end.runId}|${pointKey(end.point)}`);
      const key = `${vertex.runId}|${vertex.index}|${end.runId}`;
      if (angled.has(key)) continue;
      angled.add(key);
      junctions.push({
        kind: 'angle',
        point: end.point,
        hostRunId: vertex.runId,
        hostLeg: vertex.index,
        alongMm: 0,
        interior: false,
        runIds: [vertex.runId, end.runId],
        sections: [],
      });
    }
  for (const hit of found.values())
    junctions.push({
      kind: hit.branches.size >= 2 ? 'cross' : 'tee',
      point: hit.point,
      hostRunId: hit.host.runId,
      hostLeg: hit.host.leg,
      alongMm: hit.along,
      interior: true,
      runIds: [hit.host.runId, ...[...hit.branches].sort()],
      sections: [],
    });
  const partners = new Map<string, { runId: string; end: 'start' | 'end'; turnDeg: number }>();
  const groups = new Map<string, RunEnd[]>();
  for (const end of ends) {
    if (end.run.barriers.length > 0 || onSegment.has(`${end.runId}|${pointKey(end.point)}`)) continue;
    const key = `${end.run.classes[0]}|${family(end.run)}|${pointKey(end.point)}`;
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [end]);
    else list.push(end);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => (a.runId === b.runId ? (a.which < b.which ? -1 : 1) : a.runId < b.runId ? -1 : 1));
    const [first, second] = ordered as [RunEnd, RunEnd];
    if (ordered.length === 2) {
      const turnDeg = 180 - angleBetweenDeg(first.out, second.out);
      partners.set(`${first.runId}|${first.which}`, { runId: second.runId, end: second.which, turnDeg });
      partners.set(`${second.runId}|${second.which}`, { runId: first.runId, end: first.which, turnDeg });
    }
    const pairs = throughPairs(ordered);
    const ids = [...new Set(ordered.map((end) => end.runId))].sort();
    const through = pairs === null ? first : (pairs[0] as [RunEnd, RunEnd])[0];
    const kind: Junction['kind'] = pairs === null ? 'angle' : ordered.length === 2 ? 'reducer' : ordered.length === 3 ? 'tee' : 'cross';
    const legLength = derivedLegLength(geometry, through);
    const host = {
      hostRunId: through.runId,
      hostLeg: through.leg,
      alongMm: through.which === 'start' ? 0 : legLength,
      interior: false,
      point: through.point,
    };
    const hostFirst = [through.runId, ...ids.filter((id) => id !== through.runId)];
    if (kind === 'angle') junctions.push({ ...host, kind, runIds: ids, sections: [] });
    if (kind === 'tee' || kind === 'cross') junctions.push({ ...host, kind, runIds: hostFirst, sections: [] });
    for (const pair of pairs ?? [])
      if (!sameSection(pair[0].section, pair[1].section)) {
        const pairIds = [...new Set(pair.map((end) => end.runId))].sort();
        const sections = pair.map((end) => sectionLabel(end.section));
        junctions.push({ ...host, kind: 'reducer', runIds: pairIds, sections, hostRunId: pair[0].runId, hostLeg: pair[0].leg });
      }
  }
  junctions.sort((a, b) =>
    a.hostRunId !== b.hostRunId
      ? a.hostRunId < b.hostRunId
        ? -1
        : 1
      : a.hostLeg !== b.hostLeg
        ? a.hostLeg - b.hostLeg
        : a.alongMm - b.alongMm,
  );
  const splits = new Map<string, number[]>();
  for (const junction of junctions) {
    if (!junction.interior) continue;
    const key = `${junction.hostRunId}|${junction.hostLeg}`;
    splits.set(key, [...(splits.get(key) ?? []), junction.alongMm]);
  }
  for (const [key, list] of splits)
    splits.set(
      key,
      list.sort((a, b) => a - b),
    );
  return { junctions, splits, partners };
}

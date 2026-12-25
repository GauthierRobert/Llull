/**
 * Trench geometry and quantities (FR-S3P-49): the plan path (tangents with circular curves, the alignment geometry), the depth and cross-section at a station,
 * and the closed forms of the quantities. The trench bottom is linear in plan length between the start and end inverts. The ground is a constant elevation or a civil
 * surface (TIN) sampled along the path, piecewise linear between stations, so on every interval the depth is linear and the section area is linear (rectangular) or
 * quadratic (trapezoidal) in it: the volumes are exact integrals of that profile, not samples of a volume.
 */

import type { Vec2, Vec3 } from '@core/model/vectors';
import type { CivilModel, TrenchObject } from '@aec/civil/types';
import { surfaceTinById } from '../surface/surfaceTin';
import { elevationAt, type Tin } from '../surface/tin';
import { minOf } from '@lib/arrayExtrema';
import { alignmentLength, pointAtStation, sampleStations, validateHorizontal } from '../alignment/alignmentGeometry';

type PathInput = Pick<TrenchObject, 'points' | 'radii'>;

const horizontal = (trench: PathInput): { points: Vec2[]; radii: number[]; startStation: 0 } => ({
  points: [...trench.points],
  radii: [...trench.radii],
  startStation: 0,
});

/** Error text for an unusable plan path, or null. */
export const pathProblem = (trench: PathInput): string | null => validateHorizontal([...trench.points], [...trench.radii]);

/** Plan length of the path along its tangents and arcs. */
export const pathLength = (trench: PathInput): number => alignmentLength(horizontal(trench));

/** Trench bottom elevation at plan distance `s` from the start (linear). */
export function invertAt(trench: Pick<TrenchObject, 'startInvert' | 'endInvert'>, s: number, length: number): number {
  return length > 0 ? trench.startInvert + ((trench.endInvert - trench.startInvert) * s) / length : trench.startInvert;
}

/** Ground elevation at a plan point (null: unknown, e.g. outside the surface); a surface ground also carries its TIN, so the stations can follow its edges. */
export type Ground = ((point: Vec2) => number | null) & { readonly tin?: Tin };

/** The ground of `trench`: its constant elevation, or its surface sampled in the TIN of `civil` (always null when the surface is gone). */
export function groundOf(civil: CivilModel, trench: Pick<TrenchObject, 'groundElevation' | 'surfaceId'>): Ground {
  if (trench.surfaceId !== undefined) {
    const tin = surfaceTinById(civil, trench.surfaceId);
    return tin === null ? () => null : Object.assign((point: Vec2) => elevationAt(tin, point), { tin });
  }
  const level = trench.groundElevation;
  return () => (level === undefined ? null : level);
}

export interface TrenchStation {
  readonly station: number;
  readonly point: Vec2;
  /** Plan direction, radians (the bisector at a sharp point of intersection). */
  readonly direction: number;
  readonly invert: number;
  /** Ground elevation at the station, and depth = ground - invert (negative when the trench bottom is above the ground). */
  readonly ground: number;
  readonly depth: number;
  /** Half width at the top of the excavation (ground level). */
  readonly topHalfWidth: number;
  /** 1 / cos(deflection / 2) at a sharp point of intersection (the section is cut along the bisector, so the ring widens), else 1. */
  readonly widthScale: number;
}

/** Stations along a surface-grounded path: about this many, plus the ends and the curve elements. */
const SURFACE_SAMPLES = 200;

/** Parameter along p->q (0..1, exclusive) where it crosses the segment a->b, or null. */
function crossing(p: Vec2, q: Vec2, a: Vec2, b: Vec2): number | null {
  const [rx, ry, sx, sy] = [q[0] - p[0], q[1] - p[1], b[0] - a[0], b[1] - a[1]];
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-12) return null;
  const [wx, wy] = [a[0] - p[0], a[1] - p[1]];
  const t = (wx * sy - wy * sx) / denominator;
  const u = (wx * ry - wy * rx) / denominator;
  return t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1 ? t : null;
}

/** Stations where the path crosses an edge of the TIN: between two of them the ground is linear, so ditches and breaklines narrower than the sampling are not missed. */
function tinCrossings(input: ReturnType<typeof horizontal>, tin: Tin, length: number): number[] {
  const base = sampleStations(input, length);
  const edges = new Map<string, [Vec2, Vec2]>();
  for (let t = 0; t + 2 < tin.triangles.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const [i, j] = [tin.triangles[t + k] as number, tin.triangles[t + ((k + 1) % 3)] as number];
      const [a, b] = [tin.points[i] as Vec3, tin.points[j] as Vec3];
      edges.set(i < j ? `${i}:${j}` : `${j}:${i}`, [
        [a[0], a[1]],
        [b[0], b[1]],
      ]);
    }
  const found: number[] = [];
  for (let n = 0; n + 1 < base.length; n++) {
    const [s0, s1] = [base[n] as number, base[n + 1] as number];
    const [p, q] = [pointAtStation(input, s0), pointAtStation(input, s1)];
    if (p === null || q === null) continue;
    const [loX, hiX, loY, hiY] = [
      Math.min(p.point[0], q.point[0]),
      Math.max(p.point[0], q.point[0]),
      Math.min(p.point[1], q.point[1]),
      Math.max(p.point[1], q.point[1]),
    ];
    for (const [a, b] of edges.values()) {
      if (Math.max(a[0], b[0]) < loX || Math.min(a[0], b[0]) > hiX || Math.max(a[1], b[1]) < loY || Math.min(a[1], b[1]) > hiY) continue;
      const t = crossing(p.point, q.point, a, b);
      if (t !== null) found.push(s0 + t * (s1 - s0));
    }
  }
  return found;
}

/**
 * Stations of the path: both ends and every curve start / end, arcs subdivided to chords of at most 5 degrees, and with a surface about 200 evenly spaced plus every crossing of the path with an edge of the TIN (the ground is linear between stations).
 * @failure the ground is unknown at a station (outside the surface, surface gone) -> [] (no body, no quantity: trench_quantities reports TRN_GROUND_UNKNOWN)
 */
export function trenchStations(trench: TrenchObject, ground: Ground): TrenchStation[] {
  const input = horizontal(trench);
  const length = alignmentLength(input);
  if (!(length > 0)) return [];
  const result: TrenchStation[] = [];
  for (const station of sampleStations(
    input,
    trench.surfaceId === undefined ? length : length / SURFACE_SAMPLES,
    ground.tin === undefined ? [] : tinCrossings(input, ground.tin, length),
  )) {
    const before = pointAtStation(input, Math.max(0, station - 1e-6));
    const after = pointAtStation(input, Math.min(length, station + 1e-6));
    const at = pointAtStation(input, station);
    if (at === null || before === null || after === null) continue;
    const level = ground(at.point);
    if (level === null) return [];
    const turn = Math.atan2(Math.sin(after.direction - before.direction), Math.cos(after.direction - before.direction));
    const sharp = Math.abs(turn) > 1e-6;
    // At a sharp point the ring lies on the bisector of the two directions (a mitre join), scaled by 1 / cos(turn / 2).
    const direction = sharp ? before.direction + turn / 2 : at.direction;
    const widthScale = sharp ? 1 / Math.cos(turn / 2) : 1;
    const invert = invertAt(trench, station, length);
    const depth = level - invert;
    result.push({
      station,
      point: at.point,
      direction,
      widthScale,
      invert,
      ground: level,
      depth,
      topHalfWidth: trench.section.bottomWidth / 2 + trench.section.sideSlope * depth,
    });
  }
  return result;
}

export interface TrenchQuantities {
  /** Plan length of the path. */
  readonly length: number;
  /** False when the ground is unknown somewhere along the path: the depth based members are 0. */
  readonly groundKnown: boolean;
  readonly startDepth: number;
  readonly endDepth: number;
  readonly minDepth: number;
  /** Excavation volume: the integral of the section area along the path (depth below 0 counts as 0). */
  readonly excavation: number;
  /** Bedding layer under the carrier, from side to side: b t + s t^2 per length (wider with sloped sides). */
  readonly bedding: number;
  /** Carrier volume (its outside size over the path). */
  readonly carrier: number;
  /** Concrete surround around the carrier. */
  readonly surround: number;
  /** Concrete in total: the bedding when concrete, plus the surround. */
  readonly concrete: number;
  /** Backfill: excavation less bedding, surround and carrier. */
  readonly backfill: number;
  /** Cover over the top of the carrier (or of its surround) at the start / end and its least value along the path; null without a carrier. */
  readonly startCover: number | null;
  readonly endCover: number | null;
  readonly minCover: number | null;
  /** Section area at the start / end of the excavation. */
  readonly startArea: number;
  readonly endArea: number;
}

/** Cover (ground to the top of the carrier's concrete surround: bedding, carrier and a surround above and below it) at a depth, or null without a carrier. */
function coverAt(trench: TrenchObject, depth: number): number | null {
  if (trench.carrier === undefined) return null;
  return depth - (trench.bedding ?? 0) - trench.carrier.height - 2 * (trench.surround ?? 0);
}

const areaAt = (b: number, s: number, depth: number): number => {
  const d = Math.max(depth, 0);
  return b * d + s * d * d;
};

/**
 * The quantities of `trench`: on each interval between stations the depth is linear from d0 to d1 over the plan length l, so the section area b d + s d^2 gives
 * V = l (b (d0 + d1) / 2 + s (d0^2 + d0 d1 + d1^2) / 3); a level ground is one interval, a surface the sum over its stations. Layers under / around the carrier are
 * constant sections times the length.
 * @invariant exact for a straight or curved path (a symmetric section's centroid lies on the path, so volume = area x plan length; a sharp corner is mitred)
 */
export function trenchQuantities(trench: TrenchObject, ground: Ground): TrenchQuantities {
  const stations = trenchStations(trench, ground);
  const length = pathLength(trench);
  const { bottomWidth: b, sideSlope: s } = trench.section;
  let excavation = 0;
  for (let k = 0; k + 1 < stations.length; k++) {
    const [from, to] = [stations[k] as TrenchStation, stations[k + 1] as TrenchStation];
    const [d0, d1] = [Math.max(from.depth, 0), Math.max(to.depth, 0)];
    excavation += (to.station - from.station) * ((b * (d0 + d1)) / 2 + (s * (d0 * d0 + d0 * d1 + d1 * d1)) / 3);
  }
  const first = stations[0];
  const last = stations[stations.length - 1];
  const thickness = trench.bedding ?? 0;
  const bedding = areaAt(b, s, thickness) * length;
  const carrier = trench.carrier === undefined ? 0 : trench.carrier.width * trench.carrier.height * length;
  const t = trench.surround ?? 0;
  const surround =
    trench.carrier === undefined || t === 0
      ? 0
      : ((trench.carrier.width + 2 * t) * (trench.carrier.height + 2 * t) - trench.carrier.width * trench.carrier.height) * length;
  const concrete = (trench.concreteBed === true ? bedding : 0) + surround;
  const covers = stations.map((station) => coverAt(trench, station.depth));
  const known = covers.filter((cover): cover is number => cover !== null);
  return {
    length,
    groundKnown: stations.length > 1,
    startDepth: first === undefined ? 0 : first.depth,
    endDepth: last === undefined ? 0 : last.depth,
    minDepth: stations.length === 0 ? 0 : minOf(stations.map((station) => station.depth)),
    excavation,
    bedding,
    carrier,
    surround,
    concrete,
    backfill: excavation - bedding - surround - carrier,
    startCover: covers[0] ?? null,
    endCover: covers[covers.length - 1] ?? null,
    minCover: known.length === 0 ? null : minOf(known),
    startArea: first === undefined ? 0 : areaAt(b, s, first.depth),
    endArea: last === undefined ? 0 : areaAt(b, s, last.depth),
  };
}

/** The ring of the excavation section at a station, counter-clockwise seen from behind: bottom left, bottom right, top right, top left (top at the ground). */
export function ringAt(station: TrenchStation, bottomHalfWidth: number): [Vec3, Vec3, Vec3, Vec3] {
  const [nx, ny] = [-Math.sin(station.direction), Math.cos(station.direction)];
  const [x, y] = station.point;
  const k = station.widthScale;
  const at = (side: number, half: number, z: number): Vec3 => [x + nx * side * half * k, y + ny * side * half * k, z];
  const top = Math.max(station.ground, station.invert);
  return [
    at(1, bottomHalfWidth, station.invert),
    at(-1, bottomHalfWidth, station.invert),
    at(-1, station.topHalfWidth, top),
    at(1, station.topHalfWidth, top),
  ];
}

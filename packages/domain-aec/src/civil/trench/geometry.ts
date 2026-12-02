/**
 * Trench geometry and quantities (FR-S3P-49): the plan path (tangents with circular curves, the alignment geometry), the depth and cross-section at a station,
 * and the closed forms of the quantities. The trench bottom is linear in plan length between the start and end inverts under a level ground, so the section
 * area is linear (rectangular) or quadratic (trapezoidal) in the length and the volumes below are exact integrals, not samples.
 */

import type { Vec2, Vec3 } from '@core/model/vectors';
import type { TrenchObject } from '@aec/civil/types';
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

export interface TrenchStation {
  readonly station: number;
  readonly point: Vec2;
  /** Plan direction, radians. */
  readonly direction: number;
  readonly invert: number;
  readonly depth: number;
  /** Half width at the top of the excavation (ground level). */
  readonly topHalfWidth: number;
}

/** Stations of the path: both ends and every curve start / end, arcs subdivided to chords of at most 5 degrees. */
export function trenchStations(trench: TrenchObject): TrenchStation[] {
  const input = horizontal(trench);
  const length = alignmentLength(input);
  if (!(length > 0)) return [];
  const result: TrenchStation[] = [];
  for (const station of sampleStations(input, length)) {
    const at = pointAtStation(input, station);
    if (at === null) continue;
    const invert = invertAt(trench, station, length);
    const depth = trench.groundElevation - invert;
    result.push({
      station,
      point: at.point,
      direction: at.direction,
      invert,
      depth,
      topHalfWidth: trench.section.bottomWidth / 2 + trench.section.sideSlope * depth,
    });
  }
  return result;
}

export interface TrenchQuantities {
  /** Plan length of the path. */
  readonly length: number;
  readonly startDepth: number;
  readonly endDepth: number;
  /** Excavation volume: the integral of the section area along the path. */
  readonly excavation: number;
  /** Bedding layer under the carrier (full bottom width). */
  readonly bedding: number;
  /** Carrier volume (its outside size over the path). */
  readonly carrier: number;
  /** Concrete surround around the carrier. */
  readonly surround: number;
  /** Concrete in total: the bedding when concrete, plus the surround. */
  readonly concrete: number;
  /** Backfill: excavation less bedding, surround and carrier. */
  readonly backfill: number;
  /** Cover over the top of the carrier (or of its surround) at the start / end; null without a carrier. */
  readonly startCover: number | null;
  readonly endCover: number | null;
  /** Section area at the start / end of the excavation. */
  readonly startArea: number;
  readonly endArea: number;
}

/** Cover (ground to the top of the carrier or its surround) at a depth, or null without a carrier. */
function coverAt(trench: TrenchObject, depth: number): number | null {
  if (trench.carrier === undefined) return null;
  return depth - (trench.bedding ?? 0) - trench.carrier.height - (trench.surround ?? 0);
}

/**
 * The quantities of `trench` from the closed forms: with the depth d(l) linear from d0 to d1 over length L, the section area is b d + s d^2 and
 * V = L (b (d0 + d1) / 2 + s (d0^2 + d0 d1 + d1^2) / 3). Layers under / around the carrier are constant sections times L.
 * @invariant exact for a straight or curved path (a symmetric section's centroid lies on the path, so volume = area x plan length)
 */
export function trenchQuantities(trench: TrenchObject): TrenchQuantities {
  const length = pathLength(trench);
  const [d0, d1] = [trench.groundElevation - trench.startInvert, trench.groundElevation - trench.endInvert];
  const { bottomWidth: b, sideSlope: s } = trench.section;
  const excavation = length * ((b * (d0 + d1)) / 2 + (s * (d0 * d0 + d0 * d1 + d1 * d1)) / 3);
  const bedding = (trench.bedding ?? 0) * b * length;
  const carrier = trench.carrier === undefined ? 0 : trench.carrier.width * trench.carrier.height * length;
  const t = trench.surround ?? 0;
  const surround =
    trench.carrier === undefined || t === 0
      ? 0
      : ((trench.carrier.width + 2 * t) * (trench.carrier.height + 2 * t) - trench.carrier.width * trench.carrier.height) * length;
  const concrete = (trench.concreteBed === true ? bedding : 0) + surround;
  return {
    length,
    startDepth: d0,
    endDepth: d1,
    excavation,
    bedding,
    carrier,
    surround,
    concrete,
    backfill: excavation - bedding - surround - carrier,
    startCover: coverAt(trench, d0),
    endCover: coverAt(trench, d1),
    startArea: b * d0 + s * d0 * d0,
    endArea: b * d1 + s * d1 * d1,
  };
}

/** The ring of the excavation section at a station, counter-clockwise seen from behind: bottom left, bottom right, top right, top left. */
export function ringAt(station: TrenchStation, bottomHalfWidth: number, ground: number): [Vec3, Vec3, Vec3, Vec3] {
  const [nx, ny] = [-Math.sin(station.direction), Math.cos(station.direction)];
  const [x, y] = station.point;
  const at = (side: number, half: number, z: number): Vec3 => [x + nx * side * half, y + ny * side * half, z];
  return [
    at(1, bottomHalfWidth, station.invert),
    at(-1, bottomHalfWidth, station.invert),
    at(-1, station.topHalfWidth, ground),
    at(1, station.topHalfWidth, ground),
  ];
}

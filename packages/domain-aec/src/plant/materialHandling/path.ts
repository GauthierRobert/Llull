/**
 * The path of a conveyor in its vertical plane and in the world (gap 12 S3P-CIV-03): straight and curved sections with tangent-continuous slopes. A concave curve (sag) increases the slope, a convex curve (crest) decreases it.
 * `points` is the top of the belt at the carry side, curves sampled every 5 degrees at most; `slopes[k]` is the slope of the path at point k.
 * @invariant pure; lengths in mm; the first point is the record origin; a curve of radius R and angle A has the chord of a circle arc
 */

import { maxOf } from '@lib/arrayExtrema';
import type { Vec3 } from '@core/model/vectors';
import type { ConveyorRecord } from './model';

export interface PathStation {
  readonly point: Vec3;
  /** Slope of the path at the point, degrees above horizontal. */
  readonly slopeDeg: number;
  /** Distance along the path from the origin, mm. */
  readonly alongMm: number;
  /** Index of the section the segment ending at this point belongs to (-1 for the origin). */
  readonly section: number;
}

export interface ConveyorPath {
  readonly stations: readonly PathStation[];
  readonly lengthMm: number;
  readonly riseMm: number;
  /** Steepest absolute slope on the path, degrees. */
  readonly maxSlopeDeg: number;
  /** Unit plan direction of travel. */
  readonly heading: readonly [number, number];
}

const rad = (degrees: number): number => (degrees * Math.PI) / 180;
const MAX_STEP_DEG = 5;

/** The path of `record`, or a problem text when a section is unusable (slope reaching 90 degrees, non-positive length / radius / angle). */
export function pathOf(record: ConveyorRecord): ConveyorPath | { readonly problem: string } {
  const heading: [number, number] = [Math.cos(rad(record.headingDeg)), Math.sin(rad(record.headingDeg))];
  let [s, z, slope, along] = [0, 0, record.startSlopeDeg, 0];
  if (!(Math.abs(slope) < 89)) return { problem: `the start slope ${slope} degrees is not within +-89` };
  const stations: PathStation[] = [{ point: world(record, heading, s, z), slopeDeg: slope, alongMm: 0, section: -1 }];
  for (const [index, section] of record.sections.entries()) {
    if (section.kind === 'straight') {
      if (!(section.lengthMm > 0)) return { problem: `section ${index + 1}: straight length ${section.lengthMm} must be positive` };
      s += section.lengthMm * Math.cos(rad(slope));
      z += section.lengthMm * Math.sin(rad(slope));
      along += section.lengthMm;
      stations.push({ point: world(record, heading, s, z), slopeDeg: slope, alongMm: along, section: index });
      continue;
    }
    if (!(section.radiusMm > 0) || !(section.angleDeg > 0))
      return { problem: `section ${index + 1}: curve radius and angle must be positive` };
    const sign = section.curve === 'concave' ? 1 : -1;
    const target = slope + sign * section.angleDeg;
    if (!(Math.abs(target) < 89))
      return { problem: `section ${index + 1}: the curve would take the slope to ${target} degrees (limit +-89)` };
    const steps = Math.max(1, Math.ceil(section.angleDeg / MAX_STEP_DEG));
    const [s0, z0, a0, along0] = [s, z, slope, along];
    for (let k = 1; k <= steps; k++) {
      const a1 = a0 + (sign * section.angleDeg * k) / steps;
      s = s0 + sign * section.radiusMm * (Math.sin(rad(a1)) - Math.sin(rad(a0)));
      z = z0 + sign * section.radiusMm * (Math.cos(rad(a0)) - Math.cos(rad(a1)));
      slope = a1;
      along = along0 + (section.radiusMm * rad(section.angleDeg) * k) / steps;
      stations.push({ point: world(record, heading, s, z), slopeDeg: a1, alongMm: along, section: index });
    }
  }
  const last = stations[stations.length - 1] as PathStation;
  const first = stations[0] as PathStation;
  return {
    stations,
    lengthMm: along,
    riseMm: last.point[2] - first.point[2],
    maxSlopeDeg: maxOf(stations.map((station) => Math.abs(station.slopeDeg))),
    heading,
  };
}

function world(record: ConveyorRecord, heading: readonly [number, number], s: number, z: number): Vec3 {
  return [record.origin[0] + heading[0] * s, record.origin[1] + heading[1] * s, record.origin[2] + z];
}

/** The station nearest to `alongMm` along the path (clamped), with the interpolated point. */
export function pointAlong(path: ConveyorPath, alongMm: number): { point: Vec3; slopeDeg: number } {
  const stations = path.stations;
  const target = Math.min(Math.max(alongMm, 0), path.lengthMm);
  for (let k = 1; k < stations.length; k++) {
    const [a, b] = [stations[k - 1] as PathStation, stations[k] as PathStation];
    if (target <= b.alongMm || k === stations.length - 1) {
      const span = b.alongMm - a.alongMm;
      const t = span > 0 ? (target - a.alongMm) / span : 0;
      return {
        point: [
          a.point[0] + (b.point[0] - a.point[0]) * t,
          a.point[1] + (b.point[1] - a.point[1]) * t,
          a.point[2] + (b.point[2] - a.point[2]) * t,
        ],
        slopeDeg: a.slopeDeg + (b.slopeDeg - a.slopeDeg) * t,
      };
    }
  }
  const only = stations[0] as PathStation;
  return { point: only.point, slopeDeg: only.slopeDeg };
}

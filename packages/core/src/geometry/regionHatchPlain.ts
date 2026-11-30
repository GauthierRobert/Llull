/** A hatch reduced to the patterns every drawing exporter draws (solid, parallel lines, crossed lines). Pure. */

import type { RegionHatch } from '../model/regionHatch';
import { STANDARD_HATCH_PATTERNS, isStandardHatchName } from '../lib/hatchPatterns';

/**
 * `hatch` as a `solid` / `lines` / `cross` hatch: a named pattern becomes its first line family (crossed when a second family stands at 90°
 * to it, as ANSI37 does) at its repeat distance; the origin and the dashes are dropped. Other patterns are returned unchanged.
 */
export function plainHatch(hatch: RegionHatch): RegionHatch {
  if (!isStandardHatchName(hatch.pattern)) return hatch;
  const [first, second] = STANDARD_HATCH_PATTERNS[hatch.pattern] as ReadonlyArray<{ angle: number }>;
  const cross = second !== undefined && Math.abs(Math.cos(((second.angle - (first?.angle ?? 0)) * Math.PI) / 180)) < 1e-9;
  return { pattern: cross ? 'cross' : 'lines', angle: hatch.angle + ((first?.angle ?? 0) * Math.PI) / 180, spacing: hatch.spacing };
}

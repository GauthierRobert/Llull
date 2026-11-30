/** Hatch of a `region` entity (2D area bounded by loops). */

import { STANDARD_HATCH_NAMES } from '../lib/hatchPatterns';
import type { Vec2 } from './vectors';

/**
 * Fill patterns: `lines` = parallel lines at `angle` (45° = ANSI31), `cross` = lines at `angle` and `angle + 90°`, `solid` = filled, or a
 * standard line-family pattern by name (ANSI31..ANSI35, ANSI37; `lib/hatchPatterns.ts`) whose `angle` is the rotation of the whole pattern.
 */
export const REGION_HATCH_PATTERNS = ['solid', 'lines', 'cross', ...STANDARD_HATCH_NAMES] as const;
export type RegionHatchPattern = (typeof REGION_HATCH_PATTERNS)[number];

/** Hatch of a region; the pattern is drawn in the entity `color`. */
export interface RegionHatch {
  pattern: RegionHatchPattern;
  /** Line angle in radians, counter-clockwise from +X of the entity plane (ignored by `solid`); for a named pattern its rotation (0 = as defined). */
  angle: number;
  /** Distance between pattern lines in document units, > 0 (ignored by `solid`); for a named pattern the repeat distance of its first line family. */
  spacing: number;
  /** Pattern origin in the entity plane (default [0, 0]): the pattern is shifted so its origin lies here (ignored by `solid`). */
  origin?: Vec2;
}

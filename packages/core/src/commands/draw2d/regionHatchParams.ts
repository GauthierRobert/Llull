/** Hatch parameters shared by the commands that create or edit a region's hatch: fields, defaults, validation, summary. */

import type { RegionEntity, Vec2 } from '../../model/types';
import { type RegionHatch, type RegionHatchPattern, REGION_HATCH_PATTERNS } from '../../model/regionHatch';
import { z, looseVec2 } from '../schema';
import { pointsDiagonal } from '../../lib/extent';
import { niceStep } from '../../lib/niceStep';
import { isFiniteNumber, isPositiveNumber } from '../../lib/isFiniteNumber';
import { isStandardHatchName } from '../../lib/hatchPatterns';
import { isVec2 } from '../../lib/vec2';
import { regionNetArea } from '../../geometry/region';

/** Default angle of `lines` / `cross`: 45° (ANSI31). A named pattern is drawn as defined (rotation 0). */
const DEFAULT_LINE_ANGLE = Math.PI / 4;

/** Pattern spacing when none is given: a 1-2-5 step near 1/40 of the region diagonal. */
const DEFAULT_SPACING_DIVISOR = 40;

export const PATTERN_DESCRIPTION =
  'Hatch pattern: lines (default, 45° = ANSI31), cross, solid, none (outline only), or a standard ANSI section pattern: ' +
  'ANSI31 (iron, 45° lines), ANSI32 (steel), ANSI33 (bronze), ANSI34 (plastic), ANSI35 (fire brick), ANSI37 (lead / zinc, crossed 45° / 135°; ' +
  'the acad.pat line families, drawn at the repeat distance `spacing`; SVG / DXF export keeps only the first line family of ANSI32-35 and drops the origin).';

export const patternField = z
  .enum(['none', ...REGION_HATCH_PATTERNS])
  .describe(PATTERN_DESCRIPTION)
  .optional();

export const ANGLE_DESCRIPTION =
  'Pattern angle in radians, counter-clockwise from the plane +X. For lines / cross the line angle (default 0.7854 = 45°); for an ' +
  'ANSI pattern the rotation of the whole pattern (default 0 = as defined).';

export const angleField = z.number().describe(ANGLE_DESCRIPTION).optional();

export const SPACING_DESCRIPTION =
  'Distance between pattern lines, document units, > 0 (for an ANSI pattern the repeat distance of its first line family). ' +
  'Default about 1/40 of the region diagonal (1-2-5 step).';

export const spacingField = z.number().describe(SPACING_DESCRIPTION).optional();

export const ORIGIN_DESCRIPTION =
  'Pattern origin [x, y] in the region plane (default [0, 0]): the pattern lines are placed as if drawn from this point.';

export const originField = looseVec2(ORIGIN_DESCRIPTION).optional();

export const defaultAngleFor = (pattern: RegionHatchPattern): number => (isStandardHatchName(pattern) ? 0 : DEFAULT_LINE_ANGLE);

export const defaultSpacing = (loops: ReadonlyArray<ReadonlyArray<Vec2>>): number =>
  niceStep(pointsDiagonal(loops.flat()) / DEFAULT_SPACING_DIVISOR);

/** Message when angle / spacing / origin are unusable, else null. */
export function hatchParamIssue(
  angle: number | undefined,
  spacing: number | undefined,
  origin: readonly number[] | undefined,
): string | null {
  if (spacing !== undefined && !isPositiveNumber(spacing)) return `spacing must be > 0 (got ${String(spacing)})`;
  if (angle !== undefined && !isFiniteNumber(angle)) return 'angle must be finite';
  if (origin !== undefined && !(origin.length === 2 && isVec2(origin))) return 'origin must be [x, y] with finite numbers';
  return null;
}

/** The hatch property of a region (`{}` for no hatch); `origin` is omitted when absent or [0, 0]. */
export function hatchProperty(
  pattern: RegionHatchPattern | 'none',
  angle: number | undefined,
  spacing: number | undefined,
  origin: Vec2 | undefined,
  loops: ReadonlyArray<ReadonlyArray<Vec2>>,
): { hatch?: RegionHatch } {
  if (pattern === 'none') return {};
  const shifted = origin !== undefined && (origin[0] !== 0 || origin[1] !== 0);
  return {
    hatch: {
      pattern,
      angle: angle ?? defaultAngleFor(pattern),
      spacing: spacing ?? defaultSpacing(loops),
      ...(shifted ? { origin: [origin[0], origin[1]] as Vec2 } : {}),
    },
  };
}

/** One summary phrase of a region: id, net area, loops, hatch. */
export function describeRegion(region: RegionEntity, precision: number, areaUnit: string): string {
  const { hatch } = region;
  const at = hatch?.origin === undefined ? '' : `, origin [${hatch.origin.join(', ')}]`;
  const fill =
    hatch === undefined
      ? 'no hatch'
      : hatch.pattern === 'solid'
        ? 'solid fill'
        : `${hatch.pattern} hatch at ${((hatch.angle * 180) / Math.PI).toFixed(1)}°, spacing ${hatch.spacing}${at}`;
  const holes = region.loops.length - 1;
  return `"${region.id}" net area ${regionNetArea(region).toFixed(precision)} ${areaUnit}, ${region.loops.length} loop(s) (${holes} inside the outer), ${fill}`;
}

/** Message and fix of each `regionLoopsIssue` code. */
export const LOOP_ISSUES = {
  REGION_DEGENERATE_LOOP: [
    'a boundary loop has no area',
    'Remove the zero-area shape (collapsed polyline, collinear points) from the boundary.',
  ],
  REGION_SELF_INTERSECTING: [
    'a boundary loop crosses or touches itself (self-crossing, a vertex on another edge, a spike that doubles back)',
    'Redraw it as a simple outline (a figure-eight is two loops: split it into two closed shapes; remove the spike).',
  ],
  REGION_LOOPS_TOUCH: [
    'two boundary loops touch (shared vertex, T-contact, collinear overlap, tangency or coincident outlines)',
    'Separate the shapes by a visible gap or nest them clearly (a hole must not touch the outer edge, a circle must not be tangent to an edge).',
  ],
  REGION_LOOPS_CROSS: [
    'two boundary loops cross each other',
    'Trim the shapes so loops are nested or disjoint (crossing circles / rectangles have no single even-odd boundary).',
  ],
} as const;

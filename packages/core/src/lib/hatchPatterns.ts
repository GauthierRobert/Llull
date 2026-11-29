/**
 * Standard hatch patterns as line-family data: angle (degrees), origin, delta (shift along the line, offset perpendicular to it) and
 * dashes (positive = drawn, negative = gap, 0 = dot), in the units of the AutoCAD `acad.pat` library (inches at scale 1).
 * Source: the published `acad.pat` definitions of ANSI31-ANSI35 and ANSI37 (long-standing public definitions of the ANSI / ISO 128 section
 * symbols). ANSI36, ANSI38 and the ISO / AR families are NOT included: their lines could not be confirmed offline.
 */

export interface HatchFamily {
  /** Direction of the lines, degrees counter-clockwise from +X. */
  readonly angle: number;
  /** A point of the first line, pattern coordinates. */
  readonly origin: readonly [number, number];
  /** Per next line: [shift along the line, offset perpendicular to it]. */
  readonly delta: readonly [number, number];
  /** Dash lengths along the line (positive drawn, negative gap, 0 a dot); empty = continuous. */
  readonly dashes: readonly number[];
}

const OFFSET_45 = 0.176776695;

const family = (
  angle: number,
  origin: readonly [number, number],
  delta: readonly [number, number],
  dashes: readonly number[] = [],
): HatchFamily => ({ angle, origin, delta, dashes });

/** Line families of the standard patterns, keyed by pattern name. */
export const STANDARD_HATCH_PATTERNS = {
  ANSI31: [family(45, [0, 0], [0, 0.125])],
  ANSI32: [family(45, [0, 0], [0, 0.375]), family(45, [OFFSET_45, 0], [0, 0.375])],
  ANSI33: [family(45, [0, 0], [0, 0.25]), family(45, [OFFSET_45, 0], [0, 0.25], [0.125, -0.0625])],
  ANSI34: [0, OFFSET_45, 0.353553391, 0.530330086].map((x) => family(45, [x, 0], [0, 0.75])),
  ANSI35: [family(45, [0, 0], [0, 0.25]), family(45, [OFFSET_45, 0], [0, 0.25], [0.3125, -0.0625, 0, -0.0625])],
  ANSI37: [family(45, [0, 0], [0, 0.125]), family(135, [0, 0], [0, 0.125])],
} as const satisfies Record<string, readonly HatchFamily[]>;

export type StandardHatchName = keyof typeof STANDARD_HATCH_PATTERNS;

export const STANDARD_HATCH_NAMES = Object.keys(STANDARD_HATCH_PATTERNS) as readonly StandardHatchName[];

export const isStandardHatchName = (name: unknown): name is StandardHatchName =>
  typeof name === 'string' && Object.prototype.hasOwnProperty.call(STANDARD_HATCH_PATTERNS, name);

/** Perpendicular distance between consecutive lines of the first family at scale 1: the pattern `spacing` is scale times this. */
export function baseSpacing(name: StandardHatchName): number {
  return Math.abs((STANDARD_HATCH_PATTERNS[name] as readonly HatchFamily[])[0]?.delta[1] ?? 1);
}

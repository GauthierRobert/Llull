/**
 * Post-stall coefficients of an aero surface (13 FLT M4b): beyond the stall angle the table (truncated at clMax, see assembleTable) is continued with the
 * Viterna–Corrigan flat-plate extrapolation (Viterna & Corrigan, "Fixed pitch rotor performance of large horizontal axis wind turbines", DOE/NASA
 * Workshop on Large Horizontal Axis Wind Turbines, Cleveland, July 1982), per side from the stall point (αs, CLs, CDs) read from the table edge:
 *
 *   CL = (CDmax / 2) sin 2α + A2 cos²α / sin α          A2 = (CLs − CDmax sin αs cos αs) sin αs / cos² αs
 *   CD = CDmax sin²α + B2 cos α                          B2 = (CDs − CDmax sin² αs) / cos αs          αs <= α <= 90°
 *
 * CL and CD equal the table at αs by construction; at 90° CL = 0 and CD = CDmax (flat plate normal to the flow). CDmax = 1.11 + 0.018 AR (Viterna's
 * aspect-ratio fit, AR <= 50) unless given. The negative side mirrors the positive one (α → −α, CL → −CL). Cm is held at its stall-point value (the
 * table has no post-stall moment data). Hysteresis is not modelled (static curve). The stall point is the last table angle with |CL| within clMax
 * (the lattice sweep is discrete, so the true crossing lies between it and the next angle: the model starts at most one sweep step early, never late).
 */

import type { AeroSurface, AeroTable, PostStall } from './aeroModel';
import { lookupAero, type AeroCoefficients } from './aeroTable';

const RAD = Math.PI / 180;

/** Largest aspect ratio of Viterna's CDmax fit. */
const VITERNA_MAX_ASPECT_RATIO = 50;

/** Share of clMax the |CL| of every pivot column must reach at the stall edge of a multi-pivot table. */
const STALL_SHARE = 0.95;

/** CDmax = 1.11 + 0.018 AR of the flat plate at aspect ratio `aspectRatio` (null above VITERNA_MAX_ASPECT_RATIO or for AR <= 0). */
export function viternaCdMax(aspectRatio: number): number | null {
  return aspectRatio > 0 && aspectRatio <= VITERNA_MAX_ASPECT_RATIO ? 1.11 + 0.018 * aspectRatio : null;
}

/** Viterna–Corrigan CL and CD at `alphaDeg` in [stall.alphaDeg, 90] from the stall point (stall.alphaDeg in (0, 90)). */
export function viterna(
  alphaDeg: number,
  stall: { readonly alphaDeg: number; readonly cl: number; readonly cd: number },
  cdMax: number,
): { readonly cl: number; readonly cd: number } {
  const alpha = Math.min(90, Math.max(stall.alphaDeg, alphaDeg)) * RAD;
  const alphaS = stall.alphaDeg * RAD;
  const sinS = Math.sin(alphaS);
  const cosS = Math.cos(alphaS);
  const a2 = ((stall.cl - cdMax * sinS * cosS) * sinS) / (cosS * cosS);
  const b2 = (stall.cd - cdMax * sinS * sinS) / cosS;
  const sin = Math.sin(alpha);
  const cos = Math.cos(alpha);
  return { cl: (cdMax / 2) * Math.sin(2 * alpha) + (a2 * cos * cos) / sin, cd: cdMax * sin * sin + b2 * cos };
}

/** Table coefficients at (α, pivot) with the post-stall continuation beyond the stalled edges of `surface` (the plain lookup without `postStall`). */
export function lookupWithPostStall(surface: AeroSurface, alphaDeg: number, pivotDeg: number): AeroCoefficients {
  const { table, postStall } = surface;
  const base = lookupAero(table, alphaDeg, pivotDeg);
  if (postStall === undefined) return base;
  const [low, high] = postStall.stallAlphaDeg;
  const side = high !== null && alphaDeg > high ? 1 : low !== null && alphaDeg < low ? -1 : 0;
  if (side === 0) return base;
  const edge = side === 1 ? (high as number) : (low as number);
  const at = lookupAero(table, edge, pivotDeg);
  const { cl, cd } = viterna(side * alphaDeg, { alphaDeg: side * edge, cl: side * at.cl, cd: at.cd }, postStall.cdMax);
  return { cl: side * cl, cd, cm: at.cm, outside: at.outside, postStall: true };
}

/**
 * The post-stall block for a table assembled with stall bound `clMax`, or the reason it cannot be made: a clMax is required, at least one side of the
 * sweep must have exceeded it (the stall point is the table edge there), and without a given `cdMax` the aspect ratio must be in Viterna's fit range.
 */
export function postStallOf(
  cdMax: number | undefined,
  clMax: number | null,
  assembled: { readonly validAlphaDeg: readonly [number, number]; readonly droppedAlphaDeg: readonly number[]; readonly table: AeroTable },
  aspectRatio: number,
): PostStall | string {
  if (clMax === null) return 'profileDrag.postStall needs profileDrag.clMax: the stall angle is where |CL| reaches it';
  const [first, last] = assembled.validAlphaDeg;
  const low = assembled.droppedAlphaDeg.some((deg) => deg < first) && first < 0 && first > -90 ? first : null;
  const high = assembled.droppedAlphaDeg.some((deg) => deg > last) && last > 0 && last < 90 ? last : null;
  if (low === null && high === null)
    return `profileDrag.postStall: the sweep never stalls (no angle of attack beyond the table with |CL| > clMax ${clMax} on a side of zero): widen alphasDeg or lower clMax`;
  // one stall angle serves every pivot column, so each column must be at its stall at that angle (else its flat-plate curve starts from a point off the stall)
  const { table } = assembled;
  if (table.pivotDeg.length > 1)
    for (const [side, sign, row] of [
      [low, -1, table.cl[0]],
      [high, 1, table.cl[table.cl.length - 1]],
    ] as const) {
      const short = side === null ? undefined : (row ?? []).findIndex((cl) => sign * cl < STALL_SHARE * clMax);
      if (short !== undefined && short >= 0)
        return `profileDrag.postStall: at the stall edge ${side}° the pivot column ${table.pivotDeg[short]}° has stall-side |CL| ${(sign * ((row ?? [])[short] ?? 0)).toPrecision(3)} < ${STALL_SHARE} clMax ${clMax}: one stall angle cannot serve all pivot angles (use a single pivot angle, or a finer alphasDeg sweep so every pivot column stalls at the same angle)`;
    }
  const fit = viternaCdMax(aspectRatio);
  if (cdMax === undefined && fit === null)
    return `profileDrag.postStall.cdMax is required: aspect ratio ${aspectRatio.toPrecision(4)} is outside Viterna's fit (0, ${VITERNA_MAX_ASPECT_RATIO}]`;
  return {
    model: 'viterna-corrigan',
    cdMax: cdMax ?? (fit as number),
    cdMaxSource: cdMax === undefined ? 'viterna-aspect-ratio' : 'given',
    stallAlphaDeg: [low, high],
  };
}

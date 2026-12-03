/** Per-leg width / size changes of a run input (reducers): each must be a width / size of the spec for the run's type, and none is allowed on a run with barriers. */

import type { ContainmentSpec, ContainmentType, RunLeg } from '../model';
import { sectionOf } from './entities';

/** Input guard of one call (not a design limit): more tiers than this is refused by name. */
const MAX_TIERS = 12;

export interface LegInputSection {
  readonly widthMm?: number | undefined;
  readonly size?: string | undefined;
}

/** The first problem with the leg sections of a run of `type` under `spec`, or null. */
export function legSectionProblem(
  spec: ContainmentSpec,
  type: ContainmentType,
  legs: readonly LegInputSection[],
  barriers: number,
): string | null {
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i] as LegInputSection;
    if (leg.widthMm === undefined && leg.size === undefined) continue;
    if (type === 'reservation' || type === 'duct_bank') return `leg ${i}: a ${type} has one section for its whole length`;
    if (barriers > 0) return `leg ${i}: a run with barriers cannot change width`;
    if (type === 'conduit') {
      if (leg.widthMm !== undefined || !spec.conduitSizes.some((size) => size.size === leg.size))
        return `leg ${i}: a conduit changes size with size (one of ${spec.conduitSizes.map((size) => size.size).join(', ')})`;
    } else if (leg.size !== undefined || leg.widthMm === undefined || !spec.widthsMm.includes(leg.widthMm))
      return `leg ${i}: width ${leg.widthMm ?? 'none'} mm is not a width of the spec (widths: ${spec.widthsMm.join(', ')})`;
  }
  return null;
}

/** Why the `tiers` of a route_containment input are refused (count, pitch below the section height, a branch on another run), or null. */
export function tierProblem(
  spec: ContainmentSpec,
  input: {
    readonly type: ContainmentType;
    readonly widthMm?: number | undefined;
    readonly size?: string | undefined;
    readonly tiers?: { readonly count: number; readonly pitchMm: number } | undefined;
  },
  branch: boolean,
): { readonly code: string; readonly reason: string; readonly path: string } | null {
  const { tiers } = input;
  if (tiers === undefined) return null;
  if (input.type === 'duct_bank' || input.type === 'reservation')
    return { code: 'ELC_TIERS_UNSUPPORTED', reason: `a ${input.type} cannot be tiered`, path: 'tiers' };
  if (branch && tiers.count > 1)
    return { code: 'ELC_TIERS_UNSUPPORTED', reason: 'a branch started on another run cannot be tiered', path: 'tiers' };
  if (!Number.isInteger(tiers.count) || tiers.count < 1 || (tiers.count > 1 && !(tiers.pitchMm > 0)))
    return { code: 'ELC_ROUTE_INVALID', reason: 'tiers need an integer count >= 1 and a pitchMm > 0', path: 'tiers' };
  if (tiers.count > MAX_TIERS)
    return { code: 'ELC_ROUTE_INVALID', reason: `at most ${MAX_TIERS} tiers per call (asked for ${tiers.count})`, path: 'tiers.count' };
  const height = sectionOf(
    {
      type: input.type,
      ...(input.widthMm === undefined ? {} : { widthMm: input.widthMm }),
      ...(input.size === undefined ? {} : { size: input.size }),
      legs: [],
    },
    spec,
  )?.size[1];
  return tiers.count > 1 && height !== undefined && tiers.pitchMm < height
    ? {
        code: 'ELC_ROUTE_INVALID',
        reason: `tier pitch ${tiers.pitchMm} mm is below the section height ${height} mm: tiers would overlap`,
        path: 'tiers.pitchMm',
      }
    : null;
}

/** The stored legs of the legs of a route_containment input. */
export function runLegsOf(
  legs: ReadonlyArray<{ direction: RunLeg['direction']; length: number; widthMm?: number | undefined; size?: string | undefined }>,
): RunLeg[] {
  return legs.map((leg) => ({
    direction: leg.direction,
    length: leg.length,
    ...(leg.widthMm === undefined ? {} : { widthMm: leg.widthMm }),
    ...(leg.size === undefined ? {} : { size: leg.size }),
  }));
}

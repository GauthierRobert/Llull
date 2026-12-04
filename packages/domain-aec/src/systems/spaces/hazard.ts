/** Hazard classification input (gas zone 0 / 1 / 2 or dust zone 20 / 21 / 22) turned into the stored record, or the reason it is inconsistent. */

import { DUST_ZONES, GAS_ZONES, MAX_SURFACE_TEMP_C, type DustGroup, type GasGroup, type Hazard, type TClass } from './model';

export interface HazardInput {
  readonly zone: 0 | 1 | 2 | 20 | 21 | 22;
  readonly gasGroup?: GasGroup | undefined;
  readonly tClass?: TClass | undefined;
  readonly dustGroup?: DustGroup | undefined;
  readonly maxSurfaceTempC?: number | undefined;
}

/** The stored hazard of `input`: a gas zone needs gasGroup and tClass (and no dust field), a dust zone needs dustGroup and maxSurfaceTempC (and no gas field). */
export function hazardOf(input: HazardInput): Hazard | string {
  if ((GAS_ZONES as readonly number[]).includes(input.zone)) {
    if (input.gasGroup === undefined || input.tClass === undefined) return `gas zone ${input.zone} needs gasGroup and tClass`;
    if (input.dustGroup !== undefined || input.maxSurfaceTempC !== undefined)
      return `gas zone ${input.zone} takes no dustGroup / maxSurfaceTempC`;
    return { zone: input.zone as 0 | 1 | 2, gasGroup: input.gasGroup, tClass: input.tClass };
  }
  if (!(DUST_ZONES as readonly number[]).includes(input.zone)) return `unknown zone ${input.zone}`;
  if (input.dustGroup === undefined || input.maxSurfaceTempC === undefined)
    return `dust zone ${input.zone} needs dustGroup and maxSurfaceTempC`;
  if (input.gasGroup !== undefined || input.tClass !== undefined) return `dust zone ${input.zone} takes no gasGroup / tClass`;
  if (!(input.maxSurfaceTempC > 0 && input.maxSurfaceTempC <= MAX_SURFACE_TEMP_C))
    return `maxSurfaceTempC must be in (0, ${MAX_SURFACE_TEMP_C}] degrees C`;
  return { zone: input.zone as 20 | 21 | 22, dustGroup: input.dustGroup, maxSurfaceTempC: input.maxSurfaceTempC };
}

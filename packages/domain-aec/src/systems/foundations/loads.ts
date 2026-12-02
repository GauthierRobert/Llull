/** Vertical loads and mass ratios of the equipment foundations as data rows for `check_foundations` (the industrial foundation check reads them without importing the foundations plugin model). */

import type { CadDocument } from '@core/model/types';
import { sizedFoundations } from './size';

export interface EquipmentFoundationLoad {
  readonly tag: string;
  readonly foundationId: string;
  /** Bearing pressure under machine + concrete + grout, kPa. */
  readonly bearingKpa: number;
  /** Allowable bearing recorded on the foundation (soilBearingKpa), null when none was given. */
  readonly allowableKpa: number | null;
  readonly massRatio: number | null;
  readonly minimumRatio: number | null;
  /** Rotating equipment under the mass-ratio rule. */
  readonly rotating: boolean;
}

/** One entry per foundation whose equipment still exists. */
export function equipmentFoundationLoads(doc: CadDocument): EquipmentFoundationLoad[] {
  return sizedFoundations(doc).map((sized) => ({
    tag: sized.element.mark,
    foundationId: `efnd-${sized.element.id}`,
    bearingKpa: sized.loads.bearingKpa,
    allowableKpa: sized.record.soilBearingKpa ?? null,
    massRatio: sized.massRatio,
    minimumRatio: sized.record.minMassRatio,
    rotating: sized.record.rotating,
  }));
}

/** Figures of one check_rotor_resonance row (one rotor x harmonic x mode): crossing, smallest margin over the band, margins at the operating speeds. */

import { bandMargin, excitationHz, marginPct } from './campbellMath';
import { curveHz, sweepBandMargin, type ModeCurve } from './campbellSweep';

export interface RowFigures {
  readonly crossingRpm: number | null;
  /** Every crossing in the band of a swept mode line (it can meet a harmonic more than once); undefined for a constant frequency. */
  readonly crossingsRpm: readonly number[] | undefined;
  readonly minMarginPct: number | null;
  readonly minMarginAtRpm: number | null;
  readonly atOperating: readonly { rpm: number; excitationHz: number; marginPct: number | null }[];
  /** Why the band is only partly covered by a sweep, else null. */
  readonly coverage: string | null;
}

/**
 * Figures of a mode (`frequencyHz`, unspun) against harmonic `harmonic`: from the constant frequency (FLL-D14) or, with `curve`, from the swept mode line (FLL-D25).
 * @invariant without a curve the numbers are those of `bandMargin` / `marginPct` at `frequencyHz`; with one the crossings are roots of f(rpm) - k rpm/60, and an operating speed outside the swept range has margin null
 */
export function rowFigures(
  frequencyHz: number,
  harmonic: number,
  band: { readonly low: number; readonly high: number } | null,
  operatingRpm: readonly number[],
  curve: ModeCurve | null,
  caution: string | null = null,
): RowFigures {
  const at = (rpm: number): { rpm: number; excitationHz: number; marginPct: number | null } => {
    const hz = curve === null ? frequencyHz : curveHz(curve, rpm);
    return { rpm, excitationHz: excitationHz(harmonic, rpm), marginPct: hz === null ? null : marginPct(hz, harmonic, rpm) };
  };
  if (curve !== null) {
    const margin = band === null ? null : sweepBandMargin(curve, harmonic, band.low, band.high);
    return {
      crossingRpm: margin?.crossings[0] ?? null,
      crossingsRpm: margin?.crossings ?? [],
      minMarginPct: margin?.minMarginPct ?? null,
      minMarginAtRpm: margin?.atRpm ?? null,
      atOperating: operatingRpm.map(at),
      coverage: margin?.coverage ?? caution,
    };
  }
  const margin = band === null ? null : bandMargin(frequencyHz, harmonic, band.low, band.high);
  return {
    crossingRpm: margin?.crossingRpm ?? null,
    crossingsRpm: undefined,
    minMarginPct: margin?.minMarginPct ?? null,
    minMarginAtRpm: margin?.atRpm ?? null,
    atOperating: operatingRpm.map(at),
    coverage: caution,
  };
}

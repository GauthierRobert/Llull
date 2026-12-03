/** Forward / backward whirl of a gyroscopic spin sweep (14 FLL-D34): the CORIOLIS complex frequencies of each speed with the sense of their orbits, converted to the inertial frame. */

import type { FeResultsArtifact } from '@core/model/analysis';
import { DAT_TITLES } from './datReader';
import { WHIRL_PURITY_MIN } from './spinModes';

export interface WhirlMode {
  /** Frequency ccx printed (rotating frame), Hz. */
  readonly rotatingHz: number;
  /** Frequency of the mode seen from the inertial frame, Hz: |s f_rot + spin| for a whirl (s the orbit sense in the rotating frame), f_rot for a mode with no whirl. */
  readonly inertialHz: number;
  /** `forward`: the orbit turns with the spin in the inertial frame; `backward`: against it; `none`: axial, torsional or standing mode (no net orbit). */
  readonly sense: 'forward' | 'backward' | 'none';
  /** 1 circular orbit, 0 linear / non-orbiting (see WHIRL_PURITY_MIN). */
  readonly purity: number;
}

/** The thresholds of the whirl reading (AF-31: a llull default, reported with every gyroscopic result). */
export const WHIRL_TOLERANCES = { purityMin: WHIRL_PURITY_MIN, defaulted: true, source: 'llull heuristic' } as const;

/**
 * Whirl modes of one speed, or the reason there are none.
 * @invariant the mode order is the order of the complex table (ascending rotating-frame frequency, ccx); inertial = rotating frame + the rotation of the frame: a mode whose orbit turns with the spin (s = +1) is seen at f + spin,
 *   one that turns against it (s = -1) at spin - f, signed: negative = backward, magnitude = frequency. Valid for an axisymmetric rotor on isotropic supports (the spin does not change the structure seen from the inertial frame)
 * @failure no complex table / no whirl shapes of the speed, fewer complex modes than the perturbation step's (ccx 2.21 misses the last one now and then), or a perturbation mode with a non-positive eigenvalue (the spun structure is unstable: its complex modes mix divergent ones) -> text
 */
function speedWhirl(
  results: FeResultsArtifact,
  step: number,
  rpm: number,
  perturbation: readonly (readonly number[])[],
): readonly WhirlMode[] | string {
  const complex = results.dat?.tables.filter((table) => table.title === DAT_TITLES.coriolis)[step - 1]?.rows;
  const senses = results.spinWhirl?.[step - 1];
  if (complex === undefined || senses === undefined) return `no CORIOLIS result of ${rpm} rpm in the stored results (re-solve)`;
  if (perturbation.some((row) => !((row[1] ?? Number.NaN) > 0)))
    return `the spun structure at ${rpm} rpm is unstable (a perturbation eigenvalue is not positive: centrifugal buckling), its complex modes are not whirl modes`;
  if (complex.length !== perturbation.length)
    return `ccx returned ${complex.length} complex mode(s) at ${rpm} rpm for ${perturbation.length} requested (it misses an eigenvalue now and then): the whirl lines of that speed are not paired`;
  if (senses.length !== complex.length)
    return `the whirl shapes of ${rpm} rpm hold ${senses.length} mode(s) for ${complex.length} complex frequencies`;
  const spinHz = rpm / 60;
  return complex.map((row, index): WhirlMode => {
    const rotatingHz = row[2] ?? Number.NaN;
    const { s, purity } = senses[index] ?? { s: 0, purity: 0 };
    const signed = s * rotatingHz + spinHz;
    return s === 0
      ? { rotatingHz, inertialHz: rotatingHz, sense: 'none', purity }
      : { rotatingHz, inertialHz: Math.abs(signed), sense: signed > 0 ? 'forward' : 'backward', purity };
  });
}

/** Whirl of every swept speed (unspun excluded), in sweep order: modes, or the reason that speed has none. Null for a sweep that is not gyroscopic. */
export function sweepWhirl(
  gyroscopic: boolean,
  rpm: readonly number[],
  results: FeResultsArtifact,
  perturbation: readonly (readonly (readonly number[])[])[],
): readonly (readonly WhirlMode[] | string)[] | null {
  if (!gyroscopic) return null;
  return rpm.map((speed, index) => speedWhirl(results, index + 1, speed, perturbation[index + 1] ?? []));
}

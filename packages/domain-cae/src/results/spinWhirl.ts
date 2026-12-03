/** Forward / backward whirl of a gyroscopic spin sweep (14 FLL-D34): the CORIOLIS complex frequencies of each speed with the sense of their orbits, converted to the inertial frame. */

import type { FeResultsArtifact } from '@core/model/analysis';
import { maxOf, minOf } from '@lib/arrayExtrema';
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
 * @invariant FLL-D38 completeness guard: a complex frequency outside [min f_pert - 2 spin, max f_pert + 2 spin] Hz is spurious. The bound holds because ccx solves CORIOLIS in the basis
 *   of the perturbation modes: per eigenvector |x*Gx| <= 2 spin x*Mx and sqrt(x*Kx / x*Mx) is a Rayleigh quotient within that basis (point mass: sqrt(f^2 + spin^2) +- spin;
 *   rigid-disk tilt stays inside since Ip <= 2 J); a direct (non-modal) complex solver must re-check it. Such a frequency (ccx 2.21 added a 72 kHz mode while dropping the lowest whirl) and is dropped BEFORE the count is compared with the perturbation step's
 * @failure no complex table / no whirl shapes of the speed, fewer genuine complex modes than the perturbation step's (ccx 2.21 misses one now and then, and may stand a spurious one in for it), or a perturbation mode with a non-positive eigenvalue (the spun structure is unstable: its complex modes mix divergent ones) -> text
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
  if (senses.length !== complex.length)
    return `the whirl shapes of ${rpm} rpm hold ${senses.length} mode(s) for ${complex.length} complex frequencies`;
  const spinHz = rpm / 60;
  const perturbationHz = perturbation.map((row) => row[3] ?? Number.NaN);
  const [low, high] = [minOf(perturbationHz) - 2 * spinHz, maxOf(perturbationHz) + 2 * spinHz];
  const genuine = complex.flatMap((row, index) =>
    (row[2] ?? Number.NaN) >= low && (row[2] ?? Number.NaN) <= high ? [{ row, index }] : [],
  );
  if (genuine.length !== perturbation.length) {
    const dropped = complex.length - genuine.length;
    const spurious =
      dropped === 0
        ? ''
        : ` (${dropped} outside ${Number(low.toPrecision(5))}..${Number(high.toPrecision(5))} Hz, the perturbation range widened by 2 x spin, dropped as spurious)`;
    return `ccx returned ${complex.length} complex mode(s) at ${rpm} rpm for ${perturbation.length} requested${spurious} (it misses an eigenvalue now and then): the whirl lines of that speed are not paired`;
  }
  return genuine.map(({ row, index }): WhirlMode => {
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

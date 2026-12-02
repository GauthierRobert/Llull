/** The spin sweep inside check_rotor_resonance (14 FLL-D25): mode lines from the stored per-step tables, which rotors the sweep drives, the report fields. */

import type { SpinSweep } from '@core/model/spinSweep';
import type { ModalReport } from '../results/eigenReport';
import type { ModeCurve } from './campbellSweep';

/** A spin sweep drives the mode lines of a rotor when it names that rotor, or names none (axis + point: the case's spin speed is every checked rotor's). */
const sweepScope = (sweep: SpinSweep | undefined, rotorId: string): boolean =>
  sweep !== undefined && (sweep.rotorId === undefined || sweep.rotorId === rotorId);

/** The swept line of mode `mode` for rotor `rotorId`, or null when the sweep does not drive that rotor (or there is none). */
export const sweptLine = (
  sweep: SpinSweep | undefined,
  curves: ReadonlyMap<number, ModeCurve>,
  rotorId: string,
  mode: number,
): ModeCurve | null => (sweepScope(sweep, rotorId) ? (curves.get(mode) ?? null) : null);

/**
 * Mode line of every kept mode (none without a sweep): the frequency of the mode at each step of the sweep (unspun first), by the mode's position in the unspun table.
 * @failure the stored results hold no sweep tables, or a mode has no finite frequency at some speed -> text naming the mode
 */
export function modeCurves(sweep: SpinSweep | undefined, eigen: ModalReport, modes: ModalReport['modes']): Map<number, ModeCurve> | string {
  const spin = eigen.spin;
  const curves = new Map<number, ModeCurve>();
  if (sweep === undefined) return curves;
  for (const mode of modes) {
    const position = eigen.modes.indexOf(mode);
    const hz = (spin ?? []).map((point) => point.frequenciesHz[position] ?? Number.NaN);
    if (spin === undefined || !hz.every(Number.isFinite))
      return `its stored results do not hold the frequencies of every speed for mode ${mode.mode}`;
    curves.set(mode.mode, { rpm: spin.map((point) => point.rpm), hz });
  }
  return curves;
}

/** `data.note` and `data.sweep` of the report. */
export function sweepReport(
  sweep: SpinSweep | undefined,
  rotorIds: readonly string[],
): { note: string; sweep: { rotorId: string | null; rpm: number[]; drivenRotors: string[] } | null } {
  if (sweep === undefined)
    return {
      note: 'modal frequencies are taken as constant with rpm (no centrifugal stiffening, no gyroscopic split); the margin is against the stored modal results only',
      sweep: null,
    };
  return {
    note: `mode lines are piecewise linear between the swept speeds 0, ${sweep.rpm.join(', ')} rpm (centrifugal stiffening, no gyroscopic split; the n-th lowest mode at each speed, not tracked by shape; never extrapolated beyond the last speed); rotors the sweep does not drive keep the unspun frequencies`,
    sweep: {
      rotorId: sweep.rotorId ?? null,
      rpm: [0, ...sweep.rpm],
      drivenRotors: rotorIds.filter((rotorId) => sweepScope(sweep, rotorId)),
    },
  };
}

/** 14 FLL-D25: the speed sweep of a modal analysis: the structure spins about a fixed axis and its natural frequencies are solved at each speed (centrifugal stiffening). */

import type { Vec3 } from './vectors';

/** Most speeds of one sweep (not counting the unspun point): one `*STATIC` + `*FREQUENCY` step pair each, so the deck and the solve time grow linearly. */
export const SPIN_SWEEP_MAX_SPEEDS = 24;

export interface SpinSweep {
  /** Rotation axis direction, document axes, as given (the deck normalizes it). Non-zero. */
  readonly axis: Vec3;
  /** A point on the rotation axis, document length units. */
  readonly point: Vec3;
  /** Flight-model rotor the axis and point were read from (`set_modal_spin_sweep rotorId`), absent for a sweep given by axis and point. */
  readonly rotorId?: string;
  /** Rotor speeds, rev/min: strictly increasing, all > 0, at most SPIN_SWEEP_MAX_SPEEDS. The unspun point (0 rpm) is always solved first and is not listed. */
  readonly rpm: readonly number[];
  /**
   * 14 FLL-D34: true adds a `*COMPLEX FREQUENCY, CORIOLIS` step per speed (gyroscopic split into forward / backward whirl). The frequencies it gives are those of the ROTATING frame
   * (ccx formulates the Coriolis problem there); the whirl lines of the reports are converted to the inertial frame for an axisymmetric rotor on isotropic supports. Absent = false.
   */
  readonly gyroscopic?: boolean;
}

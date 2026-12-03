/** Codes of the spin sweep (14 FLL-D25) and their remediation texts. */

import { tableRejection } from '@core/commands/noop';
import { codeRemediation } from '../shared/codes';
import { SPIN_SWEEP_MAX_SPEEDS } from '@core/model/spinSweep';

const SPIN_REMEDIATION: Readonly<Record<string, string>> = {
  FEA_ANALYSIS_NOT_FOUND: 'list the analyses with describe_analysis, or create one with create_analysis',
  FLL_NOT_MODAL: 'a spin sweep belongs to a modal analysis: create_analysis analysisType modal',
  FLL_SPIN_SOURCE: 'give either rotorId (a rotor of the flight model) or axis together with point, not both and not neither',
  FLL_SPIN_AXIS: 'give axis as a finite non-zero [x, y, z] and point as a finite [x, y, z] (document units)',
  FLL_SPIN_RPM:
    'give rpm as a strictly increasing list of finite speeds above 0 (rev/min); the unspun point 0 is always solved and is not listed',
  FLL_SPIN_TOO_MANY: `give at most ${SPIN_SWEEP_MAX_SPEEDS} speeds (one CalculiX static + frequency step pair each): thin the grid, or sweep a narrower band`,
  FLL_SPIN_ROTOR_UNKNOWN: 'list the rotors with inspect_dynamics (data.flight.rotors) and add one with add_rotor, or give axis and point',
  FLL_SPIN_ROTOR_MOVED:
    'the rotor record changed after the sweep was set (hub or axis): run set_modal_spin_sweep again with the rotor id, then re-solve, so the structure is spun about the axis the flight model now has',
  FLL_SPIN_WHIRL_UNAVAILABLE:
    'a speed of the gyroscopic sweep has no whirl result: sweep speeds below the first bending frequency (above it the rotating-frame static step is unstable), fewer modes or re-solve; see data.whirl.unavailable',
  FLL_SPIN_RESULTS_MISSING:
    'the solved results do not hold the sweep tables: re-solve the modal analysis (fea_mesh, fea_solve) with the current set-up',
};

/** `codedRejection` with the remediation of a spin sweep code. */
export const refuseSpin = tableRejection(SPIN_REMEDIATION, codeRemediation);

/** Remediation text of a spin sweep code (spin table, else the shared table). */
export const spinRemediation = (code: string): string => SPIN_REMEDIATION[code] ?? codeRemediation(code);

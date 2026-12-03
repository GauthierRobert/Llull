/** Modes the spun steps of a spin sweep request (14 FLL-D38): the case's `modes` plus the extraction margin, which a gyroscopic sweep does not get. */

import { SPIN_EXTRA_MODES } from '../results/spinModes';
import type { DeckContext } from './context';
import { modesOf } from './eigen';

/**
 * Count of the perturbation `*FREQUENCY` step (and of the CORIOLIS step, which asks the same number): `modes + SPIN_EXTRA_MODES` for a plain sweep, `modes` for a gyroscopic one.
 * @invariant gyroscopic: no margin. Measured on ccx 2.21 (rigid block on a shaft, 6 modes): the complex step silently DROPS the lowest forward whirl when the perturbation step asks 8 modes (7 of 8 returned; 6 of 6 even when the
 *   complex step itself asks 6), so a count check cannot tell a complete table from one that lost its lowest mode; asking 6 or 7 returns the complete set. Step 1 keeps `modes` in every case
 */
export const spunModesOf = (ctx: DeckContext): number =>
  modesOf(ctx) + (ctx.analysis.spinSweep?.gyroscopic === true ? 0 : SPIN_EXTRA_MODES);

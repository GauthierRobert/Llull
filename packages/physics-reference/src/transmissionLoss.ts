/** Friction level a lossy transmission puts on its input joint (PHY-23 TR-DRV-03), the same law as the MuJoCo adapter's scheduling. */

/** Input speed (rad/s or m/s) below which the direction of power flow is read from the applied force instead of the velocity. */
const REST_SPEED = 1e-4;

/**
 * `torque` is the force the coupling puts on the input joint (the previous solve's multiplier times the row coefficient), `applied` the force
 * the loads, held actuators and servos put on it.
 * Forward (the coupling opposes the motion; at rest the applied force opposes the coupling and exceeds it): level = |T| (1 − ηf) / ηf.
 * Back-driven: level = |T| (1 − ηb), so ηb ≤ 0 holds the joint.
 */
export function transmissionLossLevel(
  efficiency: { readonly forward: number; readonly backward: number },
  torque: number,
  velocity: number,
  applied: number,
): number {
  const forward = Math.abs(velocity) > REST_SPEED ? torque * velocity < 0 : applied * torque < 0 && Math.abs(applied) > Math.abs(torque);
  return Math.abs(torque) * (forward ? (1 - efficiency.forward) / efficiency.forward : 1 - efficiency.backward);
}

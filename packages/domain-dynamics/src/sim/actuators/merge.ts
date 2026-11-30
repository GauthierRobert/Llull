/** Two actuator blocks as one: the engine takes a single block, so motors and hydraulic cylinders share one `aux`, one set of joint forces and one ledger. */

import type { ActuatorBlock } from '@core/dynamics/physicsEngine';
import { elementAt } from '@lib/elementAt';

/** `first` then `second`: slots, ledger entries and joint forces of `second` follow those of `first` (joints in common add their forces). */
export function mergeActuatorBlocks(first: ActuatorBlock, second: ActuatorBlock): ActuatorBlock {
  const joints = [...new Set([...first.joints, ...second.joints])];
  const aux0 = new Float64Array(first.size + second.size);
  aux0.set(first.aux0, 0);
  aux0.set(second.aux0, first.size);
  return {
    size: first.size + second.size,
    aux0,
    joints,
    ledgerLayout: [...first.ledgerLayout, ...second.ledgerLayout],
    advance: (state, aux, dt) => {
      const a = first.advance(state, aux.slice(0, first.size), dt);
      const b = second.advance(state, aux.slice(first.size), dt);
      const merged = new Float64Array(first.size + second.size);
      merged.set(a.aux, 0);
      merged.set(b.aux, first.size);
      const jointForces = new Float64Array(joints.length);
      for (const [block, forces] of [[first, a.jointForces] as const, [second, b.jointForces] as const])
        block.joints.forEach((id, k) => {
          const slot = joints.indexOf(id);
          jointForces[slot] = elementAt(jointForces, slot) + elementAt(forces, k);
        });
      const ledger = new Float64Array(a.ledger.length + b.ledger.length);
      ledger.set(a.ledger, 0);
      ledger.set(b.ledger, a.ledger.length);
      return {
        aux: merged,
        jointForces,
        bodyForces: [...a.bodyForces, ...b.bodyForces],
        ...(a.bodyMoments === undefined && b.bodyMoments === undefined
          ? {}
          : { bodyMoments: [...(a.bodyMoments ?? []), ...(b.bodyMoments ?? [])] }),
        ledger,
      };
    },
  };
}

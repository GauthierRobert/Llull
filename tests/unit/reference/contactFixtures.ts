/** Models for the reference engine's couplings, dry friction and end stops (DRV-V1b): closed-form and MuJoCo cross-check fixtures. */
import type { JointPhysicsBlock, SimulationModel } from '@core/dynamics/physicsEngine';
import { body, joint, model } from './modelFixtures';

const noGravity: SimulationModel['gravity'] = [0, 0, 0];

type Stop = JointPhysicsBlock['limits'][number];

export const stopPhysics = (limits: Stop[]): JointPhysicsBlock => ({
  frictionJoints: [],
  restLatch: [],
  needsLoad: false,
  frictionLevel: () => new Float64Array(0),
  limits,
});

/** Two independent hinges about +y with a rigid ratio between them: `a` carries inertia `inertiaA`, `b` a rod (mass, length, inertia about its COM). */
export function gearedPair(over: {
  ratio: number;
  inertiaA: number;
  mass?: number;
  length?: number;
  inertiaB?: number;
  gravity?: boolean;
}): SimulationModel {
  const { ratio, inertiaA, mass = 1, length = 0.5, inertiaB = 0.02, gravity = false } = over;
  return model(
    [
      body('drive', { mass: 1, centerOfMass: [0, 0, 0], inertia: [inertiaA, inertiaA, inertiaA, 0, 0, 0], joint: joint('ja') }),
      body('rod', {
        mass,
        centerOfMass: [2, 0, -length],
        inertia: [inertiaB, inertiaB, inertiaB, 0, 0, 0],
        joint: joint('jb', { anchor: [2, 0, 0] }),
      }),
    ],
    { transmissions: [{ id: 'gear', a: 'ja', b: 'jb', ratio }], gravity: gravity ? [0, 0, -9.81] : noGravity },
  );
}

/** A block of mass `mass` on a frictional slide whose axis points down a plane inclined by `incline` rad; `friction` is the Coulomb level, N. */
export function slider(over: {
  mass?: number;
  friction: number;
  incline?: number;
  speed?: number;
  stiffness?: number;
  gravity?: boolean;
}): SimulationModel {
  const { mass = 2, friction, incline = 0, speed = 0, stiffness = 0, gravity = incline !== 0 } = over;
  return model(
    [
      body('block', {
        mass,
        centerOfMass: [0, 0, 0],
        inertia: [1, 1, 1, 0, 0, 0],
        joint: joint('slide', {
          kind: 'prismatic',
          axis: [Math.cos(incline), 0, -Math.sin(incline)],
          friction,
          initialVelocity: speed,
          stiffness,
        }),
      }),
    ],
    { gravity: gravity ? [0, 0, -9.81] : noGravity },
  );
}

/** A pendulum of mass `mass` on a massless arm of `length` m about +y, hanging at q = 0 (inertia 2.05 kg·m² about the hinge), with an end stop at `max` rad (and one far below at -10). */
export function stoppedPendulum(over: {
  max: number;
  stiffness: number;
  damping: number;
  speed?: number;
  gravity?: boolean;
}): SimulationModel {
  const { max, stiffness, damping, speed = 0, gravity = true } = over;
  const [mass, length, inertia] = [2, 1, 0.05];
  const inertiaAbout = inertia + mass * length * length;
  const base = model(
    [
      body('rod', {
        mass,
        centerOfMass: [0, 0, -length],
        inertia: [inertia, inertia, inertia, 0, 0, 0],
        joint: joint('hinge', { initialVelocity: speed }),
      }),
    ],
    { gravity: gravity ? [0, 0, -9.81] : noGravity },
  );
  return { ...base, jointPhysics: stopPhysics([{ joint: 'hinge', min: -10, max, stiffness, damping, effectiveInertia: inertiaAbout }]) };
}

/**
 * Closed form of an engaged stop of inertia `inertia` (d'' = -wn² d - 2 sigma d', entry speed v), released when the push-out force K d + B d'
 * reaches zero (the port's one-sided spring-damper): depth and speed at the exit.
 */
export function stopExit(stiffness: number, damping: number, inertia: number, v: number): { depth: number; speed: number } {
  const wn = Math.sqrt(stiffness / inertia);
  const sigma = damping / (2 * inertia);
  const wd = Math.sqrt(wn * wn - sigma * sigma);
  const t = Math.atan2(-2 * sigma * wd, wn * wn - 2 * sigma * sigma) / wd;
  const wrapped = t < 0 ? t + Math.PI / wd : t;
  const decay = Math.exp(-sigma * wrapped);
  return {
    depth: (v / wd) * decay * Math.sin(wd * wrapped),
    speed: -v * decay * (Math.cos(wd * wrapped) - (sigma / wd) * Math.sin(wd * wrapped)),
  };
}

/** A block on an incline (tan θ = `slope`) whose friction level is the joint physics `level(speed, saturated)` times the normal load m g cos θ. */
export function levelledSlider(slope: number, level: (speed: number, saturated: boolean) => number, mass = 2): SimulationModel {
  const incline = Math.atan(slope);
  const normal = mass * 9.81 * Math.cos(incline);
  return {
    ...slider({ mass, incline, friction: 0 }),
    jointPhysics: {
      frictionJoints: ['slide'],
      restLatch: [true],
      needsLoad: false,
      frictionLevel: (state, observed) => Float64Array.of(normal * level(state.jointVelocity['slide'] ?? 0, observed.saturated[0] === 1)),
      limits: [],
    },
  };
}

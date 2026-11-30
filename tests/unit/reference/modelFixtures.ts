/** Small SimulationModel builders for the reference engine tests. */
import type { SimulationBody, SimulationJoint, SimulationModel } from '@core/dynamics/physicsEngine';

export const GRAVITY = 9.81;

export const noLoads: SimulationModel['loads'] = () => ({ jointForces: {}, bodyForces: {} });

export function joint(id: string, over: Partial<SimulationJoint> = {}): SimulationJoint {
  return { id, kind: 'revolute', anchor: [0, 0, 0], axis: [0, 1, 0], damping: 0, friction: 0, initialVelocity: 0, ...over };
}

export function body(id: string, over: Partial<SimulationBody> = {}): SimulationBody {
  return {
    id,
    parentId: null,
    mass: 1,
    centerOfMass: [0, 0, -1],
    inertia: [0.01, 0.01, 0.01, 0, 0, 0],
    joint: joint(`${id}_j`),
    fixed: false,
    ...over,
  };
}

export function model(bodies: SimulationBody[], over: Partial<SimulationModel> = {}): SimulationModel {
  return {
    gravity: [0, 0, -GRAVITY],
    bodies,
    transmissions: [],
    loops: [],
    solver: { integrator: 'rk4', loopTimeConstant: 1e-3, loopImpedance: 0.99 },
    servos: [],
    loads: noLoads,
    ...over,
  };
}

/** Compound pendulum hanging from the origin about +y: COM at distance `length` below, inertia `inertia` about the COM. */
export function pendulum(over: { length?: number; mass?: number; inertia?: number; speed?: number } = {}): SimulationModel {
  const { length = 1, mass = 2, inertia = 0.05, speed = 0 } = over;
  return model([
    body('rod', {
      mass,
      centerOfMass: [0, 0, -length],
      inertia: [inertia, inertia, inertia, 0, 0, 0],
      joint: joint('hinge', { initialVelocity: speed }),
    }),
  ]);
}

/** Reference solution of a nonlinear pendulum θ'' = -k sin θ by RK4 at a tiny step. */
export function rk4Pendulum(k: number, speed: number, duration: number, step = 1e-5): { angle: number; rate: number } {
  let angle = 0;
  let rate = speed;
  const f = (a: number): number => -k * Math.sin(a);
  for (let i = 0; i < Math.round(duration / step); i++) {
    const k1a = rate;
    const k1v = f(angle);
    const k2a = rate + 0.5 * step * k1v;
    const k2v = f(angle + 0.5 * step * k1a);
    const k3a = rate + 0.5 * step * k2v;
    const k3v = f(angle + 0.5 * step * k2a);
    const k4a = rate + step * k3v;
    const k4v = f(angle + step * k3a);
    angle += (step / 6) * (k1a + 2 * k2a + 2 * k3a + k4a);
    rate += (step / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
  }
  return { angle, rate };
}

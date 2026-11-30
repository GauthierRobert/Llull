/**
 * Andrews' squeezing mechanism (Bari IVP test set, 7 bodies, 3 closed loops through the hinge H at the end of body 2) as a SimulationModel in SI,
 * built from `docs/physics/10-rigid-body-dynamics/validation/andrews_reference.json`: planar bodies hinged about +z, no gravity, motor 0.033 N·m on
 * the crank, one spring between body 3 and the ground.
 */
import { readFileSync } from 'node:fs';
import type { SimulationBody, SimulationModel } from '@core/dynamics/physicsEngine';

type P = [number, number, number];

export interface AndrewsReference {
  readonly parameters: Record<string, number>;
  readonly q0: number[];
  readonly tEnd: number;
  readonly angleNames: string[];
  readonly reference: { readonly q: number[]; readonly v: number[]; readonly initialAcc12: [number, number] };
}

export const ANDREWS: AndrewsReference = JSON.parse(
  readFileSync('docs/physics/10-rigid-body-dynamics/validation/andrews_reference.json', 'utf8'),
) as AndrewsReference;

const unit = (angle: number): P => [Math.cos(angle), Math.sin(angle), 0];
const plus = (a: P, b: P, scale = 1): P => [a[0] + scale * b[0], a[1] + scale * b[1], 0];
const times = (a: P, s: number): P => [a[0] * s, a[1] * s, 0];

/** Joint ids, in the order of the angles: beta, Theta, gamma, Phi, delta, Omega, epsilon. */
export const ANDREWS_JOINTS = ['beta', 'Theta', 'gamma', 'Phi', 'delta', 'Omega', 'epsilon'] as const;

export function andrewsModel(motor = 0.033): SimulationModel {
  const p = ANDREWS.parameters as Record<string, number>;
  const g = (key: string): number => p[key] ?? Number.NaN;
  const [be, th, ga, ph, de, om, ep] = ANDREWS.q0 as [number, number, number, number, number, number, number];
  const origin: P = [0, 0, 0];
  const pivotA: P = [g('xa'), g('ya'), 0];
  const pivotB: P = [g('xb'), g('yb'), 0];
  const pointC: P = [g('xc'), g('yc'), 0];
  const hingeP = times(unit(be), g('rr'));
  const hingeH = plus(hingeP, unit(be + th), -g('d'));
  const rod4Start = plus(pivotA, unit(de), g('zt'));
  const rod6Start = plus(pivotA, unit(ep - Math.PI / 2), g('u'));
  const body = (
    id: string,
    parentId: string | null,
    mass: number,
    inertia: number,
    centerOfMass: P,
    anchor: P,
    joint: string,
    initial: number,
  ): SimulationBody => ({
    id,
    parentId,
    mass,
    centerOfMass,
    inertia: [inertia, inertia, inertia, 0, 0, 0],
    fixed: false,
    joint: { id: joint, kind: 'revolute', anchor, axis: [0, 0, 1], damping: 0, friction: 0, initialVelocity: initial },
  });
  const bodies: SimulationBody[] = [
    body('b1', null, g('m1'), g('i1'), times(unit(be), g('ra')), origin, 'beta', 0),
    body('b2', 'b1', g('m2'), g('i2'), plus(hingeP, unit(be + th), -g('da')), hingeP, 'Theta', 0),
    body('b3', null, g('m3'), g('i3'), plus(plus(pivotB, unit(ga), g('sa')), unit(ga + Math.PI / 2), g('sb')), pivotB, 'gamma', 0),
    body('b5', null, g('m5'), g('i5'), plus(plus(pivotA, unit(de), g('ta')), unit(de + Math.PI / 2), g('tb')), pivotA, 'delta', 0),
    body('b4', 'b5', g('m4'), g('i4'), plus(rod4Start, unit(ph + de - Math.PI / 2), g('e') - g('ea')), rod4Start, 'Phi', 0),
    body('b7', null, g('m7'), g('i7'), plus(plus(pivotA, unit(ep), g('ua')), unit(ep + Math.PI / 2), g('ub')), pivotA, 'epsilon', 0),
    body('b6', 'b7', g('m6'), g('i6'), plus(rod6Start, unit(om + ep), g('zf') - g('fa')), rod6Start, 'Omega', 0),
  ];
  const loop = (id: string, bodyB: string): SimulationModel['loops'][number] => ({
    id,
    kind: 'revolute',
    bodyA: 'b2',
    bodyB,
    anchor: hingeH,
    axis: [0, 0, 1],
    halfSpan: 0.005,
  });
  const onBody3 = (angle: number): P => plus(plus(pivotB, unit(angle), g('sd')), unit(angle - Math.PI / 2), g('sc'));
  return {
    gravity: [0, 0, 0],
    bodies,
    transmissions: [],
    loops: [loop('h3', 'b3'), loop('h4', 'b4'), loop('h6', 'b6')],
    solver: { integrator: 'rk4', loopTimeConstant: 1e-3, loopImpedance: 0.99 },
    servos: [],
    springs: [
      {
        id: 'squeeze',
        bodyA: 'b3',
        bodyB: 'world',
        pointA: onBody3(ga),
        pointB: pointC,
        stiffness: g('c0'),
        damping: 0,
        freeLength: g('l0'),
      },
    ],
    loads: () => ({ jointForces: { beta: motor }, bodyForces: {} }),
  };
}

/**
 * The kinematic tree of a SimulationModel in minimal coordinates: one coordinate per revolute / prismatic joint, welded bodies carry none.
 * A free 6-DOF body (a root without a joint) carries six: three world-axis translations of its centre of mass and three rotations about its
 * centre of mass in a local chart (see `freeBody.ts`).
 */

import type { SimulationBody, SimulationModel } from '@core/dynamics/physicsEngine';
import { elementAt } from '@lib/elementAt';
import { type M3, type V3, IDENTITY3, ZERO3 } from './linalg';

/** What the reference engine cannot model: thrown by `compileTree` / the engine, carried to the caller as the refusal of the run. */
export class ReferenceRefusal extends Error {
  constructor(reason: string) {
    super(`reference engine: ${reason}`);
    this.name = 'ReferenceRefusal';
  }
}

/** Orientation chart of a free body: its rotation is the three chart angles applied (intrinsic x, y, z) on `base`, re-centred between steps. */
export interface FreeChart {
  base: M3;
}

/** Suffixes of the six coordinates of a free body: world translations of the centre of mass, then rotations about its x, y, z body axes. */
const FREE_SUFFIXES = ['tx', 'ty', 'tz', 'rx', 'ry', 'rz'] as const;

interface TreeBody {
  readonly id: string;
  /** Index of the parent body, -1 = the world. */
  readonly parent: number;
  readonly mass: number;
  /** Centre of mass at t = 0, world. */
  readonly com0: V3;
  /** Inertia about the centre of mass, world axes at t = 0 (= body axes). */
  readonly inertia0: M3;
  readonly kind: 'fixed' | 'revolute' | 'prismatic' | 'free';
  /** Free bodies: the mutable orientation chart (the only state the tree holds; changed between accepted steps only). */
  readonly chart?: FreeChart;
  readonly axis0: V3;
  readonly anchor0: V3;
  /** Coordinate of the joint (a free body: the first of its six), -1 for a welded body. */
  readonly coordinate: number;
  /** Coordinates of every joint from the root to this body (own included). */
  readonly chain: readonly number[];
}

interface Coordinate {
  readonly jointId: string;
  readonly body: number;
  readonly kind: 'revolute' | 'prismatic';
  /** True for the six coordinates of a free body: bookkeeping of the engine, not a joint of the model (hidden from states and traces). */
  readonly virtual: boolean;
  readonly damping: number;
  readonly stiffness: number;
  readonly springReference: number;
  readonly armature: number;
  /** Dry (Coulomb) friction level, N·m or N; 0 = none. */
  readonly friction: number;
  readonly initialVelocity: number;
}

export interface Tree {
  readonly bodies: readonly TreeBody[];
  readonly coordinates: readonly Coordinate[];
  readonly indexOf: ReadonlyMap<string, number>;
}

const inertiaMatrix = (tensor: SimulationBody['inertia']): M3 => [
  tensor[0],
  tensor[3],
  tensor[4],
  tensor[3],
  tensor[1],
  tensor[5],
  tensor[4],
  tensor[5],
  tensor[2],
];

function unitAxis(axis: V3, jointId: string): V3 {
  const length = Math.hypot(axis[0], axis[1], axis[2]);
  if (!(length > 0)) throw new ReferenceRefusal(`joint '${jointId}' has a zero axis`);
  return [axis[0] / length, axis[1] / length, axis[2] / length];
}

/** @throws ReferenceRefusal for a ground plane, load-dependent friction levels and free bodies that hang from another body, which this engine does not model. */
export function compileTree(model: SimulationModel): Tree {
  if (model.ground !== undefined)
    throw new ReferenceRefusal(
      'the ground plane (model.ground) is not modelled: a Coulomb contact on a free body needs a friction level that follows the support force, which this engine schedules only from the state',
    );
  if (model.jointPhysics?.needsLoad === true)
    throw new ReferenceRefusal(
      'friction levels that read the joint load (radial load, bending moment) are not modelled; load-free levels are',
    );
  const indexOf = new Map<string, number>();
  const bodies: TreeBody[] = [];
  const coordinates: Coordinate[] = [];
  for (const [index, body] of model.bodies.entries()) {
    const parent = body.parentId === null ? -1 : (indexOf.get(body.parentId) ?? -2);
    if (parent === -2) throw new ReferenceRefusal(`body '${body.id}' hangs from '${body.parentId}', which does not come before it`);
    const joint = body.joint;
    if (joint === null && !body.fixed) {
      if (parent !== -1) throw new ReferenceRefusal(`free body '${body.id}' hangs from '${body.parentId}' (a free body must be a root)`);
      const first = coordinates.length;
      const twist = body.initialTwist;
      FREE_SUFFIXES.forEach((suffix, k) =>
        coordinates.push({
          jointId: `${body.id}#${suffix}`,
          body: index,
          kind: k < 3 ? 'prismatic' : 'revolute',
          virtual: true,
          damping: 0,
          stiffness: 0,
          springReference: 0,
          armature: 0,
          friction: 0,
          initialVelocity: twist === undefined ? 0 : elementAt(k < 3 ? twist.linear : twist.angular, k % 3),
        }),
      );
      bodies.push({
        id: body.id,
        parent,
        mass: body.mass,
        com0: body.centerOfMass,
        inertia0: inertiaMatrix(body.inertia),
        kind: 'free',
        chart: { base: IDENTITY3 },
        axis0: ZERO3,
        anchor0: ZERO3,
        coordinate: first,
        chain: [first, first + 1, first + 2, first + 3, first + 4, first + 5],
      });
      indexOf.set(body.id, index);
      continue;
    }
    if (joint !== null && !(joint.friction >= 0 && Number.isFinite(joint.friction)))
      throw new ReferenceRefusal(`joint '${joint.id}' has a negative or non-finite dry friction level`);
    const parentBody = bodies[parent];
    const coordinate = joint === null ? -1 : coordinates.length;
    if (joint !== null) {
      coordinates.push({
        jointId: joint.id,
        body: index,
        kind: joint.kind,
        virtual: false,
        damping: joint.damping,
        stiffness: joint.stiffness ?? 0,
        springReference: joint.springReference ?? 0,
        armature: joint.armature ?? 0,
        friction: joint.friction,
        initialVelocity: joint.initialVelocity,
      });
    }
    bodies.push({
      id: body.id,
      parent,
      mass: body.mass,
      com0: body.centerOfMass,
      inertia0: inertiaMatrix(body.inertia),
      kind: joint === null ? 'fixed' : joint.kind,
      axis0: joint === null ? ZERO3 : unitAxis(joint.axis, joint.id),
      anchor0: joint === null ? ZERO3 : joint.anchor,
      coordinate,
      chain: [...(parentBody?.chain ?? []), ...(joint === null ? [] : [coordinate])],
    });
    indexOf.set(body.id, index);
  }
  return { bodies, coordinates, indexOf };
}

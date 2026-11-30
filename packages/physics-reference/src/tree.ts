/** The kinematic tree of a SimulationModel in minimal coordinates: one coordinate per revolute / prismatic joint, welded bodies carry none. */

import type { SimulationBody, SimulationModel } from '@core/dynamics/physicsEngine';
import { type M3, type V3, ZERO3 } from './linalg';

/** What the reference engine cannot model: thrown by `compileTree` / the engine, carried to the caller as the refusal of the run. */
export class ReferenceRefusal extends Error {
  constructor(reason: string) {
    super(`reference engine: ${reason}`);
    this.name = 'ReferenceRefusal';
  }
}

interface TreeBody {
  readonly id: string;
  /** Index of the parent body, -1 = the world. */
  readonly parent: number;
  readonly mass: number;
  /** Centre of mass at t = 0, world. */
  readonly com0: V3;
  /** Inertia about the centre of mass, world axes at t = 0 (= body axes). */
  readonly inertia0: M3;
  readonly kind: 'fixed' | 'revolute' | 'prismatic';
  readonly axis0: V3;
  readonly anchor0: V3;
  /** Coordinate of the joint, -1 for a welded body. */
  readonly coordinate: number;
  /** Coordinates of every joint from the root to this body (own included). */
  readonly chain: readonly number[];
}

interface Coordinate {
  readonly jointId: string;
  readonly body: number;
  readonly kind: 'revolute' | 'prismatic';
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

/** @throws ReferenceRefusal for free bodies, lossy or backlashed transmissions and state-dependent friction levels, which this engine does not model. */
export function compileTree(model: SimulationModel): Tree {
  if (model.transmissions.some((coupling) => coupling.efficiency !== undefined || coupling.backlash !== undefined))
    throw new ReferenceRefusal('transmission losses (efficiency) and backlash are not modelled (only rigid ratio couplings)');
  if ((model.jointPhysics?.frictionJoints.length ?? 0) > 0)
    throw new ReferenceRefusal(
      'state-dependent friction levels (friction models of joint physics) are not modelled; constant dry friction is',
    );
  const indexOf = new Map<string, number>();
  const bodies: TreeBody[] = [];
  const coordinates: Coordinate[] = [];
  for (const [index, body] of model.bodies.entries()) {
    const parent = body.parentId === null ? -1 : (indexOf.get(body.parentId) ?? -2);
    if (parent === -2) throw new ReferenceRefusal(`body '${body.id}' hangs from '${body.parentId}', which does not come before it`);
    const joint = body.joint;
    if (joint === null && !body.fixed) throw new ReferenceRefusal(`body '${body.id}' is a free 6-DOF body (not modelled)`);
    if (joint !== null && !(joint.friction >= 0 && Number.isFinite(joint.friction)))
      throw new ReferenceRefusal(`joint '${joint.id}' has a negative or non-finite dry friction level`);
    const parentBody = bodies[parent];
    const coordinate = joint === null ? -1 : coordinates.length;
    if (joint !== null) {
      coordinates.push({
        jointId: joint.id,
        body: index,
        kind: joint.kind,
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

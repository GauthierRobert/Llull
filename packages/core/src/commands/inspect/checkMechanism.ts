/** check_mechanism: read-only degrees of freedom (rank of the joint constraints) of the kinematic joints and the rigid-body dynamics model. */

import type { CadDocument, Joint, Vec3 } from '../../model/types';
import { JOINT_DOF } from '../../model/joints';
import { mechanismMobility, type MechanismMobility, type MobilityCoupling, type MobilityJoint } from '../../geometry/mechanismMobility';
import { elementAt } from '../../lib/elementAt';
import { entityOfKind } from '../entity/entityOfKind';
import { planeBasis, unitAxis } from '../motion/rigidMotion';
import { GROUND } from '../../model/dynamics';
import { couplingsOf } from '../../model/transmissions';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import { type ReviewItem, reviewItem, reviewResult, reviewSummary } from '../../model/reviewEnvelope';

/** Freedoms a joint removes between two rigid bodies (6 minus the joint's own freedoms). */
const REMOVED_BY_DYNAMIC_JOINT = { revolute: 5, prismatic: 5, spherical: 3 } as const;
/** Above this many bodies the constraints are only counted, not ranked (the rank costs the cube of the body count). */
const MAX_RANKED_BODIES = 150;

interface Count {
  readonly source: 'joints' | 'dynamics';
  readonly jointIds: readonly string[];
  readonly bodies: number;
  readonly drives: number;
  /** 6 x movable bodies - constraints: a lower bound of the mobility. */
  readonly counted: number;
  /** 6 x movable bodies - rank of the constraints; null = not computed (`MAX_RANKED_BODIES`). */
  readonly ranked: MechanismMobility | null;
}

const ranked = (
  movable: readonly string[],
  joints: readonly MobilityJoint[],
  couplings: readonly MobilityCoupling[],
): MechanismMobility | null => (movable.length > MAX_RANKED_BODIES ? null : mechanismMobility(movable, joints, couplings));

/** Freedoms and first coordinate of a kinematic joint, at the rest pose. */
function kinematicFreedoms(joint: Joint): Pick<MobilityJoint, 'turns' | 'slides' | 'coordinate'> {
  const axis = unitAxis(joint.axis);
  switch (joint.kind) {
    case 'revolute':
      return { turns: axis, slides: [], coordinate: { kind: 'turn', along: axis } };
    case 'prismatic':
    case 'cam':
      return { turns: 'none', slides: [axis], coordinate: { kind: 'slide', along: axis } };
    case 'rigid':
      return { turns: 'none', slides: [] };
    case 'cylindrical':
      return { turns: axis, slides: [axis], coordinate: { kind: 'turn', along: axis } };
    case 'pin_slot':
      return { turns: axis, slides: [unitAxis(joint.slotAxis)], coordinate: { kind: 'turn', along: axis } };
    case 'planar': {
      const [u, v] = planeBasis(axis);
      return { turns: axis, slides: [u, v], coordinate: { kind: 'slide', along: u } };
    }
    case 'ball':
      return { turns: 'all', slides: [], coordinate: { kind: 'turn', along: [1, 0, 0] } };
  }
}

/** doc.joints: instances are bodies; per connected group one instance is the ground; each drive relation removes one freedom. */
function kinematicCount(doc: CadDocument): Count | null {
  const joints = doc.jointOrder.flatMap((id) => (doc.joints[id] === undefined ? [] : [doc.joints[id]]));
  if (joints.length === 0) return null;
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const up = parent.get(id) ?? id;
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  for (const joint of joints) {
    for (const id of [joint.a.instanceId, joint.b.instanceId]) if (!parent.has(id)) parent.set(id, id);
    parent.set(find(joint.a.instanceId), find(joint.b.instanceId));
  }
  const bodies = new Set(joints.flatMap((joint) => [joint.a.instanceId, joint.b.instanceId]));
  const groups = new Set([...bodies].map(find));
  const relations = doc.driveRelationOrder.flatMap((id) => {
    const relation = doc.driveRelations[id];
    return relation !== undefined && doc.joints[relation.driver] !== undefined && doc.joints[relation.driven] !== undefined
      ? [relation]
      : [];
  });
  // a cam slides its follower as its driver turns: a slide coupled to the joint it follows, like a gear (any non-zero ratio has the same rank)
  const cams = joints.flatMap((joint) =>
    joint.kind === 'cam' && doc.joints[joint.camJoint] !== undefined ? [{ driver: joint.camJoint, driven: joint.id, ratio: 1 }] : [],
  );
  const couplings = [...relations, ...cams];
  const grounds = new Set(
    [...groups].map((group) =>
      elementAt(
        [...bodies].filter((id) => find(id) === group),
        0,
      ),
    ),
  );
  const positionOf = (id: string): Vec3 => {
    const instance = entityOfKind(doc, id, ['instance']);
    return typeof instance === 'string' ? [0, 0, 0] : instance.position;
  };
  const removed = joints.reduce((sum, joint) => sum + 6 - (joint.kind === 'cam' ? 1 : JOINT_DOF[joint.kind].length), 0);
  return {
    source: 'joints',
    jointIds: joints.map((joint) => joint.id),
    bodies: bodies.size,
    drives: relations.length,
    counted: 6 * (bodies.size - groups.size) - removed - couplings.length,
    ranked: ranked(
      [...bodies].filter((id) => !grounds.has(id)),
      joints.map((joint) => ({
        id: joint.id,
        a: joint.a.instanceId,
        b: joint.b.instanceId,
        anchor: joint.pivot ?? positionOf(joint.a.instanceId),
        ...kinematicFreedoms(joint),
      })),
      couplings,
    ),
  };
}

/** doc.dynamics: fixed bodies and GROUND are the ground; each gear coupling removes one freedom; motors are the drives. */
function dynamicsCount(doc: CadDocument): Count | null {
  const dynamics = doc.dynamics;
  if (dynamics === undefined) return null;
  const joints = Object.values(dynamics.joints);
  if (joints.length === 0) return null;
  const isMovable = (bodyId: string): boolean => bodyId !== GROUND && dynamics.bodies[bodyId]?.fixed === false;
  const movable = Object.values(dynamics.bodies).flatMap((body) => (body.fixed ? [] : [body.id]));
  const removed = joints
    .filter((joint) => isMovable(joint.child) || isMovable(joint.parent))
    .reduce((sum, joint) => sum + REMOVED_BY_DYNAMIC_JOINT[joint.kind], 0);
  const gears = couplingsOf(dynamics).filter(
    (coupling) => dynamics.joints[coupling.driver] !== undefined && dynamics.joints[coupling.driven] !== undefined,
  );
  return {
    source: 'dynamics',
    jointIds: joints.map((joint) => joint.id),
    bodies: Object.keys(dynamics.bodies).length,
    drives: Object.values(dynamics.motors).filter((motor) => dynamics.joints[motor.joint] !== undefined).length,
    counted: 6 * movable.length - removed - gears.length,
    ranked: ranked(
      movable,
      joints.map((joint): MobilityJoint => {
        const axis = unitAxis(joint.axis);
        const base = { id: joint.id, a: joint.parent, b: joint.child, anchor: joint.anchor };
        if (joint.kind === 'spherical') return { ...base, turns: 'all', slides: [] };
        return joint.kind === 'revolute'
          ? { ...base, turns: axis, slides: [], coordinate: { kind: 'turn', along: axis } }
          : { ...base, turns: 'none', slides: [axis], coordinate: { kind: 'slide', along: axis } };
      }),
      gears,
    ),
  };
}

/** The mobility to report: the ranked one; a structure keeps its (negative) count, which says how many constraints are surplus. */
const mobilityOf = ({ counted, ranked }: Count): number =>
  ranked === null || ranked.mobility === 0 ? Math.min(counted, ranked?.mobility ?? counted) : ranked.mobility;

function noteFor({ source, counted, ranked }: Count): string {
  const model = source === 'joints' ? 'kinematic joints (doc.joints)' : 'rigid-body dynamics (doc.dynamics)';
  if (ranked === null)
    return `${model}: more than ${MAX_RANKED_BODIES} bodies, so only a Grubler-Kutzbach count: redundant constraints make the real mobility higher than this count`;
  const rank = `${model}: 6 x moving bodies - rank of the joint constraints at the drawn pose`;
  if (ranked.redundant === 0) return rank;
  const step = ranked.finite
    ? ', confirmed by moving the bodies a small finite step'
    : ', not confirmed by a finite step (large mechanism)';
  return `${rank}${step}; ${ranked.redundant} constraint(s) repeat others (the Grubler-Kutzbach count is ${counted}): the parts must be aligned to assemble without strain`;
}

function itemsFor(count: Count): ReviewItem[] {
  const { jointIds, bodies, drives, ranked } = count;
  const mobility = mobilityOf(count);
  const redundant = mobility > 0 && ranked !== null && ranked.redundant > 0 ? { redundant: ranked.redundant } : {};
  const values = { mobility, bodies, joints: jointIds.length, drives, ...redundant };
  const base = { values, note: noteFor(count), unverified: true } as const;
  if (mobility <= 0)
    return [
      reviewItem(
        'mechanism',
        'FPR_MECH_LOCKED',
        'fail',
        jointIds,
        'The joints leave no freedom to move: remove a joint, replace a redundant one, or check for a closed loop that is over-constrained.',
        base,
      ),
    ];
  if (mobility > drives)
    return [
      reviewItem(
        'mechanism',
        'FPR_MECH_UNDERCONSTRAINED',
        'warn',
        jointIds,
        `${mobility} freedom(s) but ${drives} drive(s): add motors / drive relations, or constrain the remaining freedoms, so the motion is fully determined.`,
        base,
      ),
    ];
  return [reviewItem('mechanism', 'FPR_MECH_OK', 'pass', jointIds, 'Every freedom of the mechanism is driven.', base)];
}

/**
 * @affects nothing — read-only; returns the CheckResult envelope (check 'mechanism') in data
 * @invariant returns the SAME document, affected []; deterministic; mobility is 6 x moving bodies - rank of the constraints at the drawn pose
 * @failure no doc.joints and no dynamics joints -> status not_run with FPR_MECH_NONE (never a pass)
 */
export const checkMechanism = defineCommand({
  name: 'check_mechanism',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Degrees of freedom (mobility) of the mechanism, from the kinematic joints (add_joint, doc.joints; instances are the bodies, one per ' +
    'connected group is the ground) and from the rigid-body dynamics model when it has joints (fixed bodies are the ground; revolute and ' +
    'prismatic joints remove 5 freedoms, spherical 3; gear couplings and drive relations remove 1 each). Constraints that repeat others ' +
    '(a planar four-bar, a slider-crank) are counted once: the mobility is 6 x moving bodies - rank of the constraints at the drawn pose, ' +
    'checked by a small finite step; joint limits, clearances and other poses are not examined. ' +
    'Items: FPR_MECH_LOCKED (fail, mobility <= 0: nothing can move), FPR_MECH_UNDERCONSTRAINED (warn, mobility greater than the number ' +
    'of drives = motors or drive relations: parts move freely), FPR_MECH_OK (pass), with values { mobility, bodies, joints, drives, redundant? }. ' +
    'No joints at all gives status not_run with FPR_MECH_NONE. status is the worst item (fail > not_run > warn > pass). Read-only. ' +
    'Next: add_joint / add_drive_relation / add_motor to fix the findings, then check_motion_clearance. Computed by llull, not approved: ' +
    'a qualified engineer must review.',
  params: z.object({}),
  run: (doc, params): CommandResult => {
    const counts = [kinematicCount(doc), dynamicsCount(doc)].flatMap((count) => (count === null ? [] : [count]));
    const items: ReviewItem[] =
      counts.length === 0
        ? [
            reviewItem(
              'mechanism',
              'FPR_MECH_NONE',
              'not_run',
              [],
              'Add joints between component instances (add_joint) or rigid-body joints (dynamics) to define a mechanism.',
              { unverified: true, note: 'no kinematic joints and no dynamics joints: there is no mechanism to count' },
            ),
          ]
        : counts.flatMap(itemsFor);
    const result = reviewResult(
      'mechanism',
      items,
      { method: 'mobility from the rank of the joint constraints', tolerances: {}, params },
      { joints: doc.joints, jointOrder: doc.jointOrder, driveRelations: doc.driveRelations, dynamics: doc.dynamics ?? null },
    );
    const mobilities = counts.map((count) => `${count.source} mobility ${mobilityOf(count)}`).join(', ');
    return report(
      doc,
      reviewSummary(
        'check_mechanism',
        result,
        counts.length === 0 ? 'No mechanism defined.' : `${mobilities}.` + ' Next: check_motion_clearance.',
      ),
      result,
    );
  },
});

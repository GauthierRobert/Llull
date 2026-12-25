// Making parts move, in the words of the person doing it: which parts, what they turn on or slide along, what drives them. Pure: from
// that draft to the one `build_project` that creates the body, the joint and the motor.

import { entityBoundsInDoc } from '@core/geometry/bounds';
import type { CadDocument, EntityId, Vec3 } from '@core/model/types';
import { applyMat3, matFromEulerXYZ } from '@lib/axisRotation';
import { humanizeName } from '@ui/components/commandPalette/paramForm';
import type { CommandAction } from '@ui/studies/studyMaterials';
import { studySolids } from '@ui/studies/partStudy';

export const GROUND = 'ground';

/** `free`: held by nothing, so it falls or flies. */
export type MotionKind = 'turn' | 'slide' | 'free';
export type MotionDrive = 'none' | 'motor';

export interface MotionDraft {
  readonly partIds: readonly EntityId[];
  /** Body the parts are mounted on, or the ground. */
  readonly mount: string;
  readonly motion: MotionKind;
  readonly axis: { readonly point: Vec3; readonly direction: Vec3 } | null;
  readonly drive: MotionDrive;
  /** rpm (turn) or mm/s (slide). */
  readonly speed: number | undefined;
  /** N·m (turn) or N (slide): the most the motor gives. */
  readonly strength: number | undefined;
}

export const nameOf = (doc: Pick<CadDocument, 'entities'>, id: EntityId): string => {
  const entity = doc.entities[id];
  return entity === undefined ? id : (entity.name ?? `${humanizeName(entity.kind)} ${id.slice(id.indexOf('-') + 1)}`);
};

/** Solids no rigid body holds yet. */
export function freeParts(doc: CadDocument): EntityId[] {
  const taken = new Set(Object.values(doc.dynamics?.bodies ?? {}).flatMap(({ entityIds }) => entityIds));
  return studySolids(doc).filter((id) => !taken.has(id));
}

export function draftName(doc: Pick<CadDocument, 'entities'>, partIds: readonly EntityId[]): string {
  const [first] = partIds;
  return first === undefined ? 'Part' : partIds.length === 1 ? nameOf(doc, first) : `${nameOf(doc, first)} + ${partIds.length - 1}`;
}

/** The line a part most likely moves on: the axis of a cylinder. Null = ask. */
export function obviousAxis(doc: CadDocument, partIds: readonly EntityId[]): MotionDraft['axis'] {
  const [only] = partIds;
  const entity = only === undefined || partIds.length !== 1 ? undefined : doc.entities[only];
  return entity?.kind === 'cylinder' ? { point: entity.position, direction: applyMat3(matFromEulerXYZ(entity.rotation), [0, 0, 1]) } : null;
}

const AXES: Readonly<Record<'x' | 'y' | 'z', Vec3>> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

/** A world axis through the middle of the parts. */
export function middleAxis(doc: CadDocument, partIds: readonly EntityId[], axis: 'x' | 'y' | 'z'): MotionDraft['axis'] {
  const boxes = partIds.flatMap((id) => {
    const entity = doc.entities[id];
    return entity === undefined ? [] : [entityBoundsInDoc(doc, entity)];
  });
  if (boxes.length === 0) return null;
  const middle = (k: 0 | 1 | 2): number => (Math.min(...boxes.map(({ min }) => min[k])) + Math.max(...boxes.map(({ max }) => max[k]))) / 2;
  return { point: [middle(0), middle(1), middle(2)], direction: AXES[axis] };
}

/** "vertical", "along X" or "tilted". */
export function directionName(direction: Vec3): string {
  const main = direction.findIndex((value) => Math.abs(value) > 0.999);
  return main === 2 ? 'vertical' : main === 0 ? 'along X' : main === 1 ? 'along Y' : 'tilted';
}

/** What is still missing, as an instruction; null = ready. */
export function motionProblem(draft: MotionDraft): string | null {
  if (draft.partIds.length === 0) return 'Choose the part that moves.';
  if (draft.motion === 'free') return null;
  if (draft.axis === null) return draft.motion === 'turn' ? 'Choose what it turns on.' : 'Choose the direction it slides in.';
  if (draft.drive === 'none') return null;
  if (draft.speed === undefined || draft.speed === 0) return 'Give the speed of the motor.';
  return draft.strength === undefined || draft.strength <= 0 ? 'Give the strength of the motor.' : null;
}

/** The body, its joint and its motor: one undo step. Only for a draft without a problem. */
export function motionActions(doc: CadDocument, draft: MotionDraft): CommandAction[] {
  const { partIds, mount, motion, axis, drive, speed, strength } = draft;
  const body = { command: 'add_rigid_body', as: 'moving', params: { entityIds: [...partIds], name: draftName(doc, partIds) } };
  if (motion === 'free' || axis === null) return [body];
  const turning = motion === 'turn';
  return [
    body,
    {
      command: 'add_body_joint',
      as: 'joint',
      params: {
        kind: turning ? 'revolute' : 'prismatic',
        child: '$moving',
        ...(mount === GROUND ? {} : { parent: mount }),
        anchor: axis.point,
        axis: axis.direction,
      },
    },
    ...(drive === 'none'
      ? []
      : [
          {
            command: 'add_motor',
            params: {
              joint: '$joint',
              kind: 'speed',
              ...(turning ? { rpm: speed, maxTorque: strength } : { speedMps: (speed ?? 0) / 1000, maxForceN: strength }),
            },
          },
        ]),
  ];
}

export function motionTitle(doc: CadDocument, draft: MotionDraft): string {
  if (draft.motion === 'free') return `${draftName(doc, draft.partIds)} moves freely`;
  const how = draft.motion === 'turn' ? 'turns' : 'slides';
  const by = draft.drive === 'none' ? '' : draft.motion === 'turn' ? `, motor at ${draft.speed} rpm` : `, motor at ${draft.speed} mm/s`;
  return `${draftName(doc, draft.partIds)} ${how}${by}`;
}

/** How each body moves, in words, by body id. */
export function movementOf(doc: Pick<CadDocument, 'dynamics'>): Record<string, string> {
  const { bodies = {}, joints = {}, motors = {} } = doc.dynamics ?? {};
  return Object.fromEntries(
    Object.values(bodies).map((body) => {
      const joint = Object.values(joints).find(({ child }) => child === body.id);
      if (joint === undefined) return [body.id, body.fixed ? 'fixed in place' : 'free'];
      const kind = joint.kind === 'prismatic' ? 'slides' : joint.kind === 'revolute' ? 'turns' : 'swivels';
      return [body.id, Object.values(motors).some((motor) => motor.joint === joint.id) ? `${kind}, motor` : kind];
    }),
  );
}

/** The part a joint, a motor or a propeller moves, by its name; the id when it has none. */
export function movedPartName(doc: Pick<CadDocument, 'dynamics'>, id: string): string {
  const { bodies = {}, joints = {}, motors = {}, propellers = {} } = doc.dynamics ?? {};
  const joint = joints[motors[id]?.joint ?? propellers[id]?.joint ?? id];
  return (joint === undefined ? undefined : bodies[joint.child]?.name) ?? id;
}

/** "Wheel motor", "Shaft propeller". */
export function driverLabel(doc: Pick<CadDocument, 'dynamics'>, id: string, what: 'motor' | 'propeller'): string {
  const name = movedPartName(doc, id);
  return name === id ? id : `${name} ${what}`;
}

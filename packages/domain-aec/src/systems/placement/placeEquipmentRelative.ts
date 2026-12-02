/** `place_equipment_relative` and `release_placement_constraint` (gap 12 S3P-EQP-10): equipment placed relative to a grid intersection, a steel member, another equipment or one of its ports, kept in place when the reference moves. */

import { defineCommand, looseVec2, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { withElement, getBuilding } from '../../building/model';
import { commitBuilding } from '../../building/evaluate/evaluateElements';
import { findEquipment } from '../ports/model';
import { refuse } from './codes';
import { getPlacement, withPlacement, type PlacementConstraint, type PlacementReference } from './model';
import { dependsOn, resolveReference, targetOf } from './resolve';

const referenceSchema = z.object({
  grid: z
    .object({
      grid: z.string().min(1).describe('Id or name of the radial grid (add_radial_grid).'),
      angleDeg: z.number().optional().describe('One of the grid angles, degrees (give angleDeg or angleLabel).'),
      angleLabel: z.string().optional().describe('Label of one grid line (give angleDeg or angleLabel).'),
      radiusMm: z.number().describe('One of the grid radii, mm.'),
    })
    .optional()
    .describe('Intersection of a radial grid line and circle (the point grid_point returns).'),
  member: z
    .object({
      member: z.string().min(1).describe('Steel member element id or mark.'),
      at: z.enum(['start', 'end', 'middle']).describe('Which point of the member: its start, end or middle (plan position).'),
    })
    .optional()
    .describe('A point of a steel member.'),
  equipment: z.string().min(1).optional().describe('Tag or element id of another equipment: its plan centre.'),
  port: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Port "<equipment tag>:<mark>" (a nozzle or a service port): its face centre; alongPortMm measures from it along the port direction.',
    ),
});

/** The reference of the params as a stored one, or the refusal (code, reason). */
function referenceOf(
  doc: Parameters<typeof findEquipment>[0],
  input: z.infer<typeof referenceSchema>,
): PlacementReference | { code: string; reason: string } {
  const given = [input.grid, input.member, input.equipment, input.port].filter((value) => value !== undefined).length;
  if (given !== 1) return { code: 'EPC_REFERENCE_INVALID', reason: 'give exactly one of grid, member, equipment, port' };
  if (input.grid !== undefined) {
    if ((input.grid.angleDeg === undefined) === (input.grid.angleLabel === undefined))
      return { code: 'EPC_REFERENCE_INVALID', reason: 'a grid reference needs exactly one of angleDeg and angleLabel' };
    return {
      kind: 'grid',
      grid: input.grid.grid,
      radiusMm: input.grid.radiusMm,
      ...(input.grid.angleDeg === undefined ? {} : { angleDeg: input.grid.angleDeg }),
      ...(input.grid.angleLabel === undefined ? {} : { angleLabel: input.grid.angleLabel }),
    };
  }
  if (input.member !== undefined) {
    const elements = Object.values(getBuilding(doc).elements);
    const member = elements.find(
      (element) => element.category === 'member' && (element.id === input.member?.member || element.mark === input.member?.member),
    );
    return member === undefined
      ? { code: 'EPC_REFERENCE_UNKNOWN', reason: `no steel member ${input.member.member}` }
      : { kind: 'member', memberId: member.id, at: input.member.at };
  }
  if (input.equipment !== undefined) {
    const element = findEquipment(doc, input.equipment);
    return element === undefined
      ? { code: 'EPC_REFERENCE_UNKNOWN', reason: `no equipment ${input.equipment}` }
      : { kind: 'equipment', equipmentId: element.id };
  }
  const split = (input.port ?? '').lastIndexOf(':');
  const owner = split > 0 ? findEquipment(doc, (input.port as string).slice(0, split)) : undefined;
  return owner === undefined || split < 0
    ? { code: 'EPC_REFERENCE_UNKNOWN', reason: `no port ${input.port}: use "<equipment tag>:<mark>"` }
    : { kind: 'port', equipmentId: owner.id, mark: (input.port as string).slice(split + 1) };
}

/**
 * @affects systems.placement.constraints[equipment id] (one per equipment; a second call replaces it); the equipment location and everything derived from it (ports, bodies, foundation, attached runs)
 * @invariant the constraint stores the reference by id (rename-stable) and the offsets; whenever the reference moves, the equipment follows (reconcile); constraints are evaluated in dependency order (a reference before the equipment that reads it), so a chain settles whatever the order of creation; moving the equipment itself does not change the constraint (it snaps back when the reference next moves)
 * @failure unknown equipment -> EPC_EQUIPMENT_UNKNOWN; unknown / unresolvable reference -> EPC_REFERENCE_UNKNOWN; not exactly one reference kind -> EPC_REFERENCE_INVALID; a reference that depends on this equipment -> EPC_CYCLE
 */
export const placeEquipmentRelative = defineCommand({
  name: 'place_equipment_relative',
  description:
    'Place equipment relative to something else and keep it there: reference = exactly one of grid { grid, angleDeg | angleLabel, radiusMm } (a radial grid intersection), member { member, at start | end | middle } (a steel member point, plan), ' +
    'equipment (another equipment centre) or port "<tag>:<mark>" (a nozzle or service port face; alongPortMm moves the equipment along the port direction, e.g. a pump 1500 mm in front of a vessel nozzle). ' +
    'offsetMm [dx, dy] is added in world axes. The equipment centre goes to the reference point + offsets (plan only; its elevation and rotation are unchanged). The constraint is stored (one per equipment; a ' +
    'second call replaces it) and re-evaluated whenever the reference moves, so the equipment, its ports, its foundation and the runs attached to it follow; a deleted reference releases the constraint. ' +
    'Chains settle in dependency order whatever the order they were created in; a cycle is refused (EPC_CYCLE). Moving the equipment by hand does not change the constraint. Returns elementId, constraintId, reference, target [x, y], moved [dx, dy], replaced.',
  params: z.object({
    equipment: z.string().min(1).describe('Tag or element id of the equipment to place.'),
    reference: referenceSchema.describe('What it is placed relative to (exactly one of grid, member, equipment, port).'),
    offsetMm: looseVec2('Plan offset [dx, dy] added to the reference point in world axes, mm. Default [0, 0].').optional(),
    alongPortMm: z
      .number()
      .optional()
      .describe('Port references only: distance along the port plan direction (away from its equipment), mm. Default 0.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
      refuse(doc, 'place_equipment_relative', code, reason, [], paths);
    const element = findEquipment(doc, params.equipment);
    if (element === undefined) return fail('EPC_EQUIPMENT_UNKNOWN', `no equipment ${params.equipment}`, ['equipment']);
    const reference = referenceOf(doc, params.reference);
    if ('code' in reference) return fail(reference.code, reference.reason, ['reference']);
    if (
      reference.kind !== 'grid' &&
      reference.kind !== 'member' &&
      (reference.equipmentId === element.id || dependsOn(doc, reference.equipmentId).has(element.id))
    )
      return fail('EPC_CYCLE', `${element.mark} cannot be placed relative to something that is placed relative to it`, ['reference']);
    if (params.alongPortMm !== undefined && reference.kind !== 'port')
      return fail('EPC_REFERENCE_INVALID', 'alongPortMm belongs to a port reference', ['alongPortMm']);
    const offset = params.offsetMm ?? [0, 0];
    if (offset.length !== 2 || !offset.every(Number.isFinite))
      return fail('EPC_REFERENCE_INVALID', 'offsetMm must be [dx, dy]', ['offsetMm']);
    const constraint: PlacementConstraint = {
      id: element.id,
      reference,
      offsetMm: [offset[0] as number, offset[1] as number],
      alongPortMm: params.alongPortMm ?? 0,
    };
    if (resolveReference(doc, reference) === null)
      return fail('EPC_REFERENCE_UNKNOWN', 'the reference does not resolve (check the grid line / circle, the port mark)', ['reference']);
    const target = targetOf(doc, constraint);
    if (target === null) return fail('EPC_REFERENCE_UNKNOWN', 'the reference does not resolve', ['reference']);
    const slice = getPlacement(doc);
    const replaced = Object.hasOwn(slice.constraints, element.id);
    const stored = withPlacement(doc, {
      ...slice,
      constraints: { ...slice.constraints, [element.id]: constraint },
      constraintOrder: replaced ? slice.constraintOrder : [...slice.constraintOrder, element.id],
    });
    const moved = commitBuilding(
      stored,
      withElement(getBuilding(stored), { ...element, location: [target[0], target[1]] }),
      [element.id],
      '',
    );
    const delta: [number, number] = [target[0] - element.location[0], target[1] - element.location[1]];
    return {
      document: moved.document,
      summary: `Placed ${element.mark} at [${target.map((value) => +value.toFixed(6)).join(', ')}] relative to ${describeReference(reference)}${replaced ? ' (replaced its constraint)' : ''}; moved [${delta.map((value) => +value.toFixed(6)).join(', ')}].`,
      affected: [element.id, ...moved.affected.filter((id) => id !== element.id)],
      data: { elementId: element.id, constraintId: element.id, reference, target, moved: delta, replaced },
    };
  },
});

function describeReference(reference: PlacementReference): string {
  switch (reference.kind) {
    case 'grid':
      return `grid ${reference.grid} (${reference.angleLabel ?? `${reference.angleDeg} deg`}, R ${reference.radiusMm})`;
    case 'member':
      return `${reference.at} of member ${reference.memberId}`;
    case 'equipment':
      return `equipment ${reference.equipmentId}`;
    case 'port':
      return `port ${reference.equipmentId}:${reference.mark}`;
  }
}

/**
 * @affects systems.placement.constraints[equipment id] removed; the equipment stays where it is
 * @failure unknown equipment -> EPC_EQUIPMENT_UNKNOWN; no constraint -> EPC_NO_CONSTRAINT
 */
export const releasePlacementConstraint = defineCommand({
  name: 'release_placement_constraint',
  description:
    'Release the placement constraint of an equipment (place_equipment_relative): it stays where it is and no longer follows its reference. Refusals: EPC_EQUIPMENT_UNKNOWN, EPC_NO_CONSTRAINT.',
  params: z.object({ equipment: z.string().min(1).describe('Tag or element id of the equipment.') }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, reason: string): CommandResult =>
      refuse(doc, 'release_placement_constraint', code, reason, [], ['equipment']);
    const element = findEquipment(doc, params.equipment);
    if (element === undefined) return fail('EPC_EQUIPMENT_UNKNOWN', `no equipment ${params.equipment}`);
    const slice = getPlacement(doc);
    if (!Object.hasOwn(slice.constraints, element.id)) return fail('EPC_NO_CONSTRAINT', `${element.mark} has no placement constraint`);
    const constraints = Object.fromEntries(Object.entries(slice.constraints).filter(([id]) => id !== element.id));
    return {
      document: withPlacement(doc, { ...slice, constraints, constraintOrder: slice.constraintOrder.filter((id) => id !== element.id) }),
      summary: `Released the placement constraint of ${element.mark}.`,
      affected: [element.id],
      data: { elementId: element.id },
    };
  },
});

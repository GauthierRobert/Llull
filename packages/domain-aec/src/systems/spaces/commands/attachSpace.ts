/** `attach_space` (FR-S3P-23): a space that follows an object (maintenance volume of a pump, escape route of a platform). */

import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { proposeTag } from '../../naming/rules';
import { placementOf } from '../../coordinates/placement';
import { refuseSpaces } from '../codes';
import { SPACE_KINDS, findSpace, getSpaces, withSpaces, type Space } from '../model';
import { spaceSummary, volumeOf, type Volume } from '../volume';
import { hazardOf } from '../hazard';
import { hazardParam } from './defineSpace';

/** `<tag>-<kind>`, with a numeric suffix when taken. */
function freeName(taken: ReadonlySet<string>, base: string): string {
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

/**
 * @affects systems.spaces.spaces[spaceId | new id] (the space then follows the object)
 * @invariant the volume is NOT stored: it is recomputed from the host placement on every read (base centre = host plan location at its level elevation + offset rotated by the host plan angle, size along the host axes), so a moved host moves its spaces; a host turned off-axis makes a prism
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; neither / both of spaceId and kind, or no size -> SPC_ATTACH_INVALID; unknown space -> SPC_SPACE_UNKNOWN; unknown / unplaced object -> SPC_OBJECT_UNKNOWN; size <= 0 -> SPC_EMPTY_VOLUME; duplicate name -> SPC_NAME_DUPLICATE
 */
export const attachSpace = defineCommand({
  name: 'attach_space',
  description:
    'Attach a space to an object so it follows it (FR-S3P-23): objectId = equipment tag / mark or building element id; the box of size [dx, dy, dz] has its BASE centre at the object placement point ' +
    '(equipment: plan location at its level elevation) + offset [x, y, z] rotated by the object plan angle (dz of the offset is vertical). Either create a new space (kind + size, optional name / hazard) or turn an existing box space into an attachment where it stands (spaceId; size and offset are its current extent and position unless given; a prism is refused). ' +
    'Maintenance and operation spaces then take part in run_interference_check as the maintenance / operational aspect. Mm documents only. Returns data.space { id, name, kind, centre (true box centre), min, max }.',
  params: z.object({
    objectId: z.string().min(1).describe('Equipment tag (mark) or building element id the space follows.'),
    offset: vec3(
      'Offset [x, y, z] of the base centre from the object placement point, mm; x / y rotate with the object plan angle. Required for a new space; an existing space keeps where it is (its offset is computed).',
    ).optional(),
    spaceId: z.string().describe('Id or name of an existing space to attach (omit for a new space).').optional(),
    kind: z.enum(SPACE_KINDS).describe('Kind of the new space (omit with spaceId).').optional(),
    size: vec3('Box size [dx, dy, dz] along the object axes, mm (> 0); required for a new space.').optional(),
    name: z.string().min(1).describe('Name of the new space (default "<tag>-<kind>").').optional(),
    hazard: hazardParam.optional(),
  }),
  run: (doc, { objectId, offset: offsetParam, spaceId, kind, size, name, hazard }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseSpaces(doc, 'attach_space', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    if ((spaceId === undefined) === (kind === undefined))
      return fail('SPC_ATTACH_INVALID', 'give exactly one of spaceId (existing) and kind (new)', [], ['spaceId', 'kind']);
    const slice = getSpaces(doc);
    const existing = spaceId === undefined ? undefined : findSpace(slice, spaceId);
    if (spaceId !== undefined && existing === undefined) return fail('SPC_SPACE_UNKNOWN', `no space "${spaceId}"`, [spaceId], ['spaceId']);
    const host = placementOf(doc, objectId);
    if (host === null) return fail('SPC_OBJECT_UNKNOWN', `no placed equipment or element "${objectId}"`, [objectId], ['objectId']);
    const current: Volume | null = existing === undefined ? null : volumeOf(doc, existing);
    if (current?.polygon !== undefined || current?.pieces !== undefined)
      return fail(
        'SPC_ATTACH_INVALID',
        `${existing?.name ?? ''} is a prism or path: attach a box space (define one, or give kind + size for a new one)`,
        [],
        ['spaceId'],
      );
    const [cos, sin] = [Math.cos(host.angle), Math.sin(host.angle)];
    const quarterTurn = Math.abs(cos) < 1e-9;
    if (current !== null && size === undefined && Math.abs(sin * cos) > 1e-9)
      return fail('SPC_ATTACH_INVALID', 'the host is turned off the axes: give the size along its axes', [], ['size']);
    const world: Vec3 | undefined =
      current === null ? undefined : [current.max[0] - current.min[0], current.max[1] - current.min[1], current.max[2] - current.min[2]];
    const extent: Vec3 | undefined = size ?? (world === undefined ? undefined : quarterTurn ? [world[1], world[0], world[2]] : world);
    if (extent === undefined) return fail('SPC_ATTACH_INVALID', 'a new space needs size [dx, dy, dz]', [], ['size']);
    let offset: Vec3 | undefined = offsetParam;
    if (offset === undefined && current !== null) {
      const [dx, dy] = [(current.min[0] + current.max[0]) / 2 - host.point[0], (current.min[1] + current.max[1]) / 2 - host.point[1]];
      offset = [cos * dx + sin * dy, -sin * dx + cos * dy, current.min[2] - host.point[2]];
    }
    if (offset === undefined)
      return fail('SPC_ATTACH_INVALID', 'a new space needs offset [x, y, z] from the object placement point', [], ['offset']);
    if (extent.some((length) => length <= 0))
      return fail('SPC_EMPTY_VOLUME', `size [${extent.join(', ')}] has a zero or negative length`, [], ['size']);
    const attachedTo = { objectId: host.id, offset, size: extent };
    let space: Space;
    if (existing !== undefined) {
      const { shape: _shape, ...rest } = existing;
      space = { ...rest, attachedTo };
    } else {
      const spaceKind = kind as (typeof SPACE_KINDS)[number];
      if ((spaceKind === 'hazardous') !== (hazard !== undefined))
        return fail(
          'SPC_HAZARD_MISSING',
          spaceKind === 'hazardous' ? 'a hazardous space needs hazard' : `hazard is only for kind hazardous, not ${spaceKind}`,
          [],
          ['hazard'],
        );
      const stored = hazard === undefined ? undefined : hazardOf(hazard);
      if (typeof stored === 'string') return fail('SPC_HAZARD_MISSING', stored, [], ['hazard']);
      const taken = new Set(Object.values(slice.spaces).map((candidate) => candidate.name));
      const proposal = name === undefined ? proposeTag(doc, 'space') : undefined;
      if (name !== undefined && taken.has(name)) return fail('SPC_NAME_DUPLICATE', `a space "${name}" exists`, [], ['name']);
      space = {
        id: nextId('space'),
        name: name ?? (proposal?.ok === true && !taken.has(proposal.tag) ? proposal.tag : freeName(taken, `${host.tag}-${spaceKind}`)),
        kind: spaceKind,
        attachedTo,
        ...(stored === undefined ? {} : { hazard: stored }),
      };
    }
    const spaces = { ...slice.spaces, [space.id]: space };
    const spaceOrder = existing === undefined ? [...slice.spaceOrder, space.id] : slice.spaceOrder;
    const volume = volumeOf(doc, space) as Volume;
    return {
      document: withSpaces(doc, { ...slice, spaces, spaceOrder }),
      summary: `Attached ${space.kind} space ${space.name} (${space.id}) to ${host.tag} (${host.id}): size [${extent.join(', ')}], offset [${offset.join(', ')}] mm.`,
      affected: [space.id],
      data: { space: { ...spaceSummary(space, volume), objectId: host.id, offset, size: extent } },
    };
  },
});

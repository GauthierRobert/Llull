/** `space_contents` (FR-S3P-22): the objects of a space by membership rule. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseSpaces } from '../codes';
import { findSpace, getSpaces } from '../model';
import { objectIsMember, spaceObjects } from '../objects';
import { spaceSummary, volumeOf } from '../volume';

/**
 * @invariant pure query; objects are building elements and clash-source runs (pipe runs, containment, ducts: one object per run), each tested box by box (the AABB of every solid box); centroid = volume-weighted centre of the boxes in the space, overlap = one box intersects with positive volume, inside = every box fully in the space; a prism, rotated box or path corridor is tested exactly in plan against its convex pieces (not by bounding box)
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; unknown space -> SPC_SPACE_UNKNOWN; attached to a deleted object -> SPC_HOST_MISSING
 */
export const spaceContents = defineCommand({
  name: 'space_contents',
  description:
    'List the objects in a space (id or name) by rule: centroid (the centre of the object extent is inside), overlap (the extents intersect with positive volume), inside (fully inside). ' +
    'Objects are building elements (equipment, members, pipes, trays, walls ...) and routed runs (pipe, containment, duct runs); kinds optionally keeps only those categories (e.g. ["equipment"], "run" for routed runs). ' +
    'Object extents are axis-aligned boxes; the space footprint (prism, corridor) is tested exactly. data.objects = [{ id, tag, kind }] sorted by tag, data.space = { id, name, kind, centre, min, max }.',
  annotations: { readOnly: true },
  params: z.object({
    spaceId: z.string().min(1).describe('Id or name of the space.'),
    rule: z.enum(['centroid', 'overlap', 'inside']).describe('Membership rule (default centroid).').optional(),
    kinds: z
      .array(z.string())
      .describe('Only these object kinds: building categories ("equipment", "member", "pipe" ...) or "run" for routed runs.')
      .optional(),
  }),
  run: (doc, { spaceId, rule: ruleParam, kinds }): CommandResult => {
    const rule = ruleParam ?? 'centroid';
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseSpaces(doc, 'space_contents', code, message, ids);
    if (doc.units !== 'mm') return fail('SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const space = findSpace(getSpaces(doc), spaceId);
    if (space === undefined) return fail('SPC_SPACE_UNKNOWN', `no space "${spaceId}"`, [spaceId]);
    const volume = volumeOf(doc, space);
    if (volume === null)
      return fail('SPC_HOST_MISSING', `${space.name} is attached to ${space.attachedTo?.objectId ?? '?'}, which no longer exists`, [
        space.id,
      ]);
    const objects = spaceObjects(doc)
      .filter((object) => (kinds === undefined || kinds.includes(object.kind)) && objectIsMember(volume, object, rule))
      .map(({ id, tag, kind }) => ({ id, tag, kind }));
    return {
      document: doc,
      summary: `${space.name}: ${objects.length} object(s) by ${rule}${objects.length === 0 ? '' : ` (${objects.map((object) => object.tag).join(', ')})`}.`,
      affected: [],
      data: { objects, space: spaceSummary(space, volume), rule },
    };
  },
});

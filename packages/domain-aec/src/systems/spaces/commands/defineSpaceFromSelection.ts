/** `define_space_from_selection` (FR-S3P-22): a box space around the bounds of chosen objects, grown by a margin. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { refuseSpaces } from '../codes';
import { SPACE_KINDS, type Hazard } from '../model';
import { spaceObjects } from '../objects';
import { hazardParam } from './defineSpace';
import { addSpace } from './newSpace';

const MAX_SELECTION = 100000;

/**
 * @affects systems.spaces.spaces[new id]
 * @invariant the box is the union of the AABBs of every solid box of the objects, grown by `margin` on all six sides, stored in world mm (a fixed volume: it does not follow the objects afterwards)
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; an object id / mark that is not a measurable object -> SPC_OBJECT_UNKNOWN (nothing is created); duplicate name -> SPC_NAME_DUPLICATE; hazardous without hazard -> SPC_HAZARD_MISSING; unknown parent -> SPC_PARENT_UNKNOWN
 */
export const defineSpaceFromSelection = defineCommand({
  name: 'define_space_from_selection',
  description:
    'Define a box space around chosen objects: the union of their bounds (equipment by mark, building elements and routed runs by id, as listed by space_contents) grown by margin mm on every side. ' +
    'The space is a fixed volume (it does not follow the objects when they move; use attach_space for a space that follows one object). Kinds, parent and hazard as define_space. Mm documents only. ' +
    'Returns data.space { id, name, kind, centre, min, max } (world extent).',
  params: z.object({
    name: z.string().min(1).describe('Unique space name, e.g. "MAINT-P201".'),
    kind: z
      .enum(SPACE_KINDS)
      .describe('Space kind (see define_space): keep_out / maintenance / operation / lifting must stay free of other objects.'),
    objectIds: z
      .array(z.string().min(1))
      .min(1)
      .max(MAX_SELECTION)
      .describe('Ids or marks of the objects to enclose (equipment marks, building element ids, run ids).'),
    margin: z.number().min(0).max(1e6).describe('Distance in mm added on all six sides of the bounds (default 0).').optional(),
    parentId: z.string().describe('Id or name of the parent space.').optional(),
    hazard: hazardParam.optional(),
  }),
  run: (doc, { name, kind, objectIds, margin, parentId, hazard }): CommandResult => {
    if (doc.units !== 'mm')
      return refuseSpaces(doc, 'define_space_from_selection', 'SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const objects = spaceObjects(doc);
    const byKey = new Map(objects.flatMap((object) => [[object.id, object] as const, [object.tag, object] as const]));
    const missing = objectIds.filter((key) => !byKey.has(key));
    if (missing.length > 0)
      return refuseSpaces(doc, 'define_space_from_selection', 'SPC_OBJECT_UNKNOWN', `no measurable object ${missing.join(', ')}`, missing, [
        'objectIds',
      ]);
    const chosen = [...new Set(objectIds.map((key) => byKey.get(key)))].flatMap((object) => (object === undefined ? [] : [object]));
    const grow = margin ?? 0;
    const min = [0, 1, 2].map((axis) => minOf(chosen.map((object) => object.min[axis] as number)) - grow);
    const max = [0, 1, 2].map((axis) => maxOf(chosen.map((object) => object.max[axis] as number)) + grow);
    return addSpace(doc, {
      command: 'define_space_from_selection',
      name,
      kind,
      parentId,
      hazard: hazard as Hazard | undefined,
      shape: {
        box: { min: [min[0] as number, min[1] as number, min[2] as number], max: [max[0] as number, max[1] as number, max[2] as number] },
      },
      origin: `around ${chosen.length} object(s) with margin ${grow} mm`,
    });
  },
});

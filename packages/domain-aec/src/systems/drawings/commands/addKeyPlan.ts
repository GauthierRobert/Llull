/** `add_key_plan` (FR-S3P-38): a key plan of drawing volumes in the corner panel of a drawing. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { findDrawing, getDrawings } from '../model';
import { buildCatalog } from '../read';
import { findSpace, getSpaces } from '../../spaces/model';
import { currentRefusal, restamped } from './restamp';
import { unitsRefusal } from './shared';
import { MAX_KEY_PLAN } from '../limits';

/**
 * @affects systems.drawings.drawings[drawingId].keyPlan (replaced), content hash and svg hash re-stamped
 * @invariant the key plan draws the given drawing volumes in plan, the volume of the drawing shaded; revision and clouds stay; only a drawing that is up to date is edited (an edit never hides a model change)
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; unknown drawing -> DRW_DRAWING_UNKNOWN; a volume that is not a drawing_volume space -> DRW_VOLUME_UNKNOWN; drawing out of date -> DRW_DRAWING_OUT_OF_DATE; source gone -> DRW_SOURCE_MISSING
 */
export const addKeyPlan = defineCommand({
  name: 'add_key_plan',
  description:
    'Place a key plan on a drawing: a small plan in the side panel of the sheet showing the given drawing volumes (spaces of kind drawing_volume, id or name) as labelled rectangles, the volume of this drawing shaded. ' +
    'Replaces the previous key plan of the drawing. The drawing must be up to date (update_drawings first). Returns data.drawing { id, name, keyPlanVolumes, svgSha256 }.',
  params: z.object({
    drawingId: z.string().min(1).describe('Id or name of the drawing, e.g. "AREA-A plan".'),
    volumes: z.array(z.string().min(1)).min(1).max(MAX_KEY_PLAN).describe('Ids or names of the drawing volumes to show.'),
  }),
  run: (doc, { drawingId, volumes }, ctx): CommandResult => {
    const refused = unitsRefusal(doc, 'add_key_plan');
    if (refused !== null) return refused;
    const record = findDrawing(getDrawings(doc), drawingId);
    if (record === undefined)
      return refuseDrawings(doc, 'add_key_plan', 'DRW_DRAWING_UNKNOWN', `no drawing "${drawingId}"`, [drawingId], ['drawingId']);
    const spaces = getSpaces(doc);
    const ids: string[] = [];
    for (const reference of volumes) {
      const space = findSpace(spaces, reference);
      if (space?.kind !== 'drawing_volume')
        return refuseDrawings(
          doc,
          'add_key_plan',
          'DRW_VOLUME_UNKNOWN',
          `no drawing_volume space "${reference}"`,
          [reference],
          ['volumes'],
        );
      if (!ids.includes(space.id)) ids.push(space.id);
    }
    const catalog = buildCatalog(doc);
    const blocked = currentRefusal(doc, 'add_key_plan', [record], catalog);
    if (blocked !== null) return blocked;
    const next = restamped(doc, [[record, { ...record, keyPlan: ids }]], catalog, ctx?.hiddenLines);
    if (next === null) return refuseDrawings(doc, 'add_key_plan', 'DRW_SOURCE_MISSING', `${record.name}: its source is gone`, [record.id]);
    const stored = getDrawings(next).drawings[record.id];
    return {
      document: next,
      summary: `Added a key plan of ${ids.length} drawing volume(s) to ${record.name} (${record.id}).`,
      affected: [record.id],
      data: { drawing: { id: record.id, name: record.name, keyPlanVolumes: ids.length, svgSha256: stored?.svgHash } },
    };
  },
});

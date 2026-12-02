/** `set_drawing_template` (S3P-DRW-11): switch the border and paper of a set of drawings at once. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { getDrawings } from '../model';
import { borderSchema, paperSchema } from '../schemas';
import { buildCatalog } from '../read';
import { currentRefusal, restamped } from './restamp';
import { selectDrawings } from './selectDrawings';
import { unitsRefusal } from './shared';

/**
 * @affects systems.drawings.drawings[drawingIds].border / paper (content hash and svg hash re-stamped)
 * @invariant one template over the whole set, all or none; revision and clouds stay; only drawings that are up to date are edited
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; neither border nor paper given -> DRW_PAPER_INVALID; unknown drawing -> DRW_DRAWING_UNKNOWN; no drawings -> DRW_NO_DRAWINGS; a drawing out of date -> DRW_DRAWING_OUT_OF_DATE
 */
export const setDrawingTemplate = defineCommand({
  name: 'set_drawing_template',
  description:
    'Switch the drawing template (border + title block, paper size) of a set of drawings at once: border frame | none and / or paper A0..A4. drawingIds (ids or names) limits the set (default every drawing). ' +
    'The drawings are regenerated in place (the scale is chosen again when it was automatic); they must be up to date (update_drawings first). Returns data.drawings = [{ id, name, border, paper, scale, svgSha256 }].',
  params: z.object({
    drawingIds: z.array(z.string().min(1)).describe('Drawing ids or names (default all drawings).').optional(),
    border: borderSchema.describe('frame = border and title block, none = views only.').optional(),
    paper: paperSchema.describe('Paper size A0..A4.').optional(),
  }),
  run: (doc, { drawingIds, border, paper }, ctx): CommandResult => {
    const refused = unitsRefusal(doc, 'set_drawing_template');
    if (refused !== null) return refused;
    if (border === undefined && paper === undefined)
      return refuseDrawings(doc, 'set_drawing_template', 'DRW_PAPER_INVALID', 'give border and / or paper', [], ['border', 'paper']);
    const selected = selectDrawings(doc, drawingIds);
    if ('unknown' in selected)
      return refuseDrawings(
        doc,
        'set_drawing_template',
        'DRW_DRAWING_UNKNOWN',
        `no drawing "${selected.unknown}"`,
        [selected.unknown],
        ['drawingIds'],
      );
    if (selected.drawings.length === 0)
      return refuseDrawings(doc, 'set_drawing_template', 'DRW_NO_DRAWINGS', 'the document has no drawings');
    const catalog = buildCatalog(doc);
    const blocked = currentRefusal(doc, 'set_drawing_template', selected.drawings, catalog);
    if (blocked !== null) return blocked;
    const next = restamped(
      doc,
      selected.drawings.map(
        (record) =>
          [record, { ...record, ...(border === undefined ? {} : { border }), ...(paper === undefined ? {} : { paper }) }] as const,
      ),
      catalog,
      ctx?.hiddenLines,
    );
    if (next === null) return refuseDrawings(doc, 'set_drawing_template', 'DRW_SOURCE_MISSING', 'a drawing source is gone', []);
    const stored = getDrawings(next);
    const rows = selected.drawings.map((record) => {
      const updated = stored.drawings[record.id] ?? record;
      return {
        id: updated.id,
        name: updated.name,
        border: updated.border,
        paper: updated.paper,
        scale: updated.scale ?? null,
        svgSha256: updated.svgHash,
      };
    });
    return {
      document: next,
      summary: `Set ${[border === undefined ? '' : `border ${border}`, paper === undefined ? '' : `paper ${paper}`].filter(Boolean).join(', ')} on ${rows.length} drawing(s).`,
      affected: rows.map((row) => row.id),
      data: { drawings: rows },
    };
  },
});

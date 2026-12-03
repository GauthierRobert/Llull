/** `set_drawing_template` (S3P-DRW-11): switch the border and paper of a set of drawings at once. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseDrawings } from '../codes';
import { getDrawings } from '../model';
import { borderSchema, paperSchema } from '../schemas';
import { buildCatalog } from '../read';
import { currentRefusal, restamped } from './restamp';
import { drawingsOfPackage, selectDrawings } from './selectDrawings';
import { unitsRefusal } from './shared';

/**
 * @affects systems.drawings.drawings[drawingIds or the drawings of workPackageId].border / paper (content hash and svg hash re-stamped)
 * @invariant one template over the whole set, all or none; revision and clouds stay; only drawings that are up to date are edited; workPackageId selects the drawings of a work package (volume drawings of its spaces, query drawings of its objects, descendant packages included); with drawingIds too, the drawings named that belong to it
 * @failure unknown work package -> DRW_WORK_PACKAGE_UNKNOWN; a package with no drawings -> DRW_NO_DRAWINGS; non-mm document -> DRW_UNITS_UNSUPPORTED; neither border nor paper given -> DRW_PAPER_INVALID; unknown drawing -> DRW_DRAWING_UNKNOWN; a drawing out of date -> DRW_DRAWING_OUT_OF_DATE
 */
export const setDrawingTemplate = defineCommand({
  name: 'set_drawing_template',
  description:
    'Switch the drawing template (border + title block, paper size) of a set of drawings at once: border frame | none and / or paper A0..A4. drawingIds (ids or names) limits the set (default every drawing); workPackageId limits it to the drawings of a work package (define_work_package): the volume drawings of the spaces it holds and the query drawings of the objects it holds, its descendant packages included (with drawingIds too: the named drawings that belong to it). ' +
    'The drawings are regenerated in place (the scale is chosen again when it was automatic); they must be up to date (update_drawings first). Returns data.drawings = [{ id, name, border, paper, scale, svgSha256 }] and data.skipped = the drawings named in drawingIds that are outside the work package [{ id, name }].',
  params: z.object({
    drawingIds: z.array(z.string().min(1)).describe('Drawing ids or names (default all drawings).').optional(),
    workPackageId: z
      .string()
      .min(1)
      .describe(
        'Id of a work package (define_work_package): only its drawings (volume drawings of its spaces, query drawings of its objects, descendant packages included).',
      )
      .optional(),
    border: borderSchema.describe('frame = border and title block, none = views only.').optional(),
    paper: paperSchema.describe('Paper size A0..A4.').optional(),
  }),
  run: (doc, { drawingIds, workPackageId, border, paper }, ctx): CommandResult => {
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
    const inPackage = workPackageId === undefined ? undefined : drawingsOfPackage(doc, selected.drawings, workPackageId);
    if (workPackageId !== undefined && inPackage === null)
      return refuseDrawings(
        doc,
        'set_drawing_template',
        'DRW_WORK_PACKAGE_UNKNOWN',
        `no work package "${workPackageId}"`,
        [workPackageId],
        ['workPackageId'],
      );
    const drawings = inPackage ?? selected.drawings;
    const skipped =
      drawingIds === undefined || inPackage === undefined || inPackage === null
        ? []
        : selected.drawings.filter((record) => !inPackage.includes(record));
    if (drawings.length === 0)
      return refuseDrawings(
        doc,
        'set_drawing_template',
        'DRW_NO_DRAWINGS',
        workPackageId === undefined
          ? 'the document has no drawings'
          : `work package ${workPackageId} has no drawings (or none of the named ones)`,
        workPackageId === undefined ? [] : [workPackageId],
      );
    const catalog = buildCatalog(doc);
    const blocked = currentRefusal(doc, 'set_drawing_template', drawings, catalog);
    if (blocked !== null) return blocked;
    const next = restamped(
      doc,
      drawings.map(
        (record) =>
          [record, { ...record, ...(border === undefined ? {} : { border }), ...(paper === undefined ? {} : { paper }) }] as const,
      ),
      catalog,
      ctx?.hiddenLines,
    );
    if (next === null) return refuseDrawings(doc, 'set_drawing_template', 'DRW_SOURCE_MISSING', 'a drawing source is gone', []);
    const stored = getDrawings(next);
    const rows = drawings.map((record) => {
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
      summary: `Set ${[border === undefined ? '' : `border ${border}`, paper === undefined ? '' : `paper ${paper}`].filter(Boolean).join(', ')} on ${rows.length} drawing(s)${workPackageId === undefined ? '' : ` of work package ${workPackageId}`}${skipped.length === 0 ? '' : `; skipped ${skipped.length} named drawing(s) outside the package: ${skipped.map((record) => record.name).join(', ')}`}.`,
      affected: rows.map((row) => row.id),
      data: { drawings: rows, skipped: skipped.map((record) => ({ id: record.id, name: record.name })) },
    };
  },
});

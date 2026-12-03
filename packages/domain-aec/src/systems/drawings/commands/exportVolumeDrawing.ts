/** `export_volume_drawing`: the SVG / DXF of a drawing, drawn now from the document. */

import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { exportRefusal, report } from '@core/commands/noop';
import { sha256Hex } from '@lib/sha256';
import { refuseDrawings } from '../codes';
import { generate, labelTexts } from '../generate';
import { findDrawing, getDrawings } from '../model';
import { dxfOf, type DrawPrimitive } from '../primitives';
import { buildCatalog, isMissing } from '../read';
import { unitsRefusal } from './shared';

const stem = (name: string): string => name.replace(/[^A-Za-z0-9._-]/g, '_');

/**
 * @affects none (query: returns the same document; the drawing is in `data.files[]`)
 * @invariant drawn from the document as it is now, byte-deterministic (the same bytes as long as the drawing is up to date: `data.upToDate`, `data.matchesRecord` compares the svg hash with the record); revision clouds of the record are drawn; always NOT FOR CONSTRUCTION in the title block
 * @failure non-mm document -> DRW_UNITS_UNSUPPORTED; unknown drawing -> DRW_DRAWING_UNKNOWN; source gone -> DRW_SOURCE_MISSING; export-controlled content without confirmation -> MAT_EXPORT_CONTROLLED
 */
export const exportVolumeDrawing = defineCommand({
  name: 'export_volume_drawing',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export a drawing made by create_volume_drawings / create_drawings_by_query as SVG and / or DXF R12 (the same primitives in both: layers per object kind, hidden and centre-line types, revision clouds on layer DRW-REV), drawn now from the document and byte-deterministic. ' +
    'drawingId = id or name. data = { drawing { id, name, revision }, paper, scale, upToDate (the content hash still matches), matchesRecord (the svg hash equals the stored one), files: [{ name, format, content, sha256 }], labels: [{ kind label | elevation | dimension, text, objectId, view, sheet }], fits }. ' +
    'Save with llull export_volume_drawing --save <dir>.',
  params: z.object({
    drawingId: z.string().min(1).describe('Id or name of the drawing, e.g. "AREA-A plan".'),
    formats: z
      .array(z.enum(['svg', 'dxf']))
      .min(1)
      .describe('Output formats (default ["svg"]).')
      .optional(),
    confirmExportControlled,
  }),
  run: (doc, params, ctx): CommandResult => {
    const refusedUnits = unitsRefusal(doc, 'export_volume_drawing');
    if (refusedUnits !== null) return refusedUnits;
    const refused = exportRefusal(doc, 'export_volume_drawing', 'sheet', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const record = findDrawing(getDrawings(doc), params.drawingId);
    if (record === undefined)
      return refuseDrawings(
        doc,
        'export_volume_drawing',
        'DRW_DRAWING_UNKNOWN',
        `no drawing "${params.drawingId}"`,
        [params.drawingId],
        ['drawingId'],
      );
    const generated = generate(doc, record, buildCatalog(doc), ctx?.hiddenLines);
    if (isMissing(generated))
      return refuseDrawings(doc, 'export_volume_drawing', generated.code, `${record.name}: ${generated.missing}`, [record.id]);
    const files = (params.formats ?? ['svg'])
      .filter((format, at, all) => all.indexOf(format) === at)
      .map((format) => {
        const content = format === 'svg' ? generated.svg : dxfOf(generated.rendered.primitives as readonly DrawPrimitive[]);
        return { name: `${stem(record.name)}.${format}`, format, content, sha256: sha256Hex(content) };
      });
    const upToDate = generated.read.contentHash === record.contentHash;
    return report(
      doc,
      `export_volume_drawing: ${record.name} rev ${record.revision} 1:${generated.rendered.scale} on ${record.paper}: ${files.map((file) => file.name).join(', ')}${upToDate ? '' : '; OUT OF DATE (update_drawings)'}; ${labelTexts(generated.rendered.labels).length} label(s)${generated.rendered.fits ? '' : '; DRW_OVERFLOW: larger than the sheet at this scale'}; NOT FOR CONSTRUCTION`,
      {
        drawing: { id: record.id, name: record.name, revision: record.revision },
        paper: record.paper,
        scale: generated.rendered.scale,
        upToDate,
        matchesRecord: sha256Hex(generated.svg) === record.svgHash,
        files,
        labels: generated.rendered.labels,
        fits: generated.rendered.fits,
      },
    );
  },
});

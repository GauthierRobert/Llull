import type { CommandResult } from '../types';
import { defineCommand, z, confirmExportControlled } from '../schema';
import { exportRefusal, report } from '../noop';
import { MM_PER_UNIT } from '../../model/units';
import { Dxf2000Writer } from '../../lib/dxf2000';
import { exportSelection, selectionRefused, useSelectionField } from './exportSelection';
import { writeDraftItem } from './draftDxf';
import { isRefusal, planDraftExport, skippedNote } from './draftExport';

/**
 * @affects none; data = { filename, dxf, version, units, entityCount, layers, exported, dimensions, skipped }
 * @invariant R2000 (AC1015) ASCII; a DIMENSION's block *D<n> is in BLOCKS and BLOCK_RECORD, its style in DIMSTYLE;  entities in world xy at their plane elevation; $INSUNITS = document units; import_dxf reads it back
 * @failure empty ids / unknown id / non-2D id / id on a tilted plane, an image or with a dangling dimension / no 2D entity -> EXPORT2D_* refusal
 */
export const exportDxf = defineCommand({
  name: 'export_dxf',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Export 2D drafting entities (all of them, or `ids`) to an R2000 (AC1015) ASCII DXF (AutoCAD-compatible structure; verified with ezdxf, not yet opened in AutoCAD itself; ' +
    'import_dxf reads it back). Mapping: line -> LINE, circle -> CIRCLE, arc -> ARC, polyline -> LWPOLYLINE, rectangle -> closed LWPOLYLINE, ' +
    'ellipse -> ELLIPSE, spline -> SPLINE (the exact Catmull-Rom curve as a degree-3 B-spline), point -> POINT, text -> TEXT (MTEXT when it has ' +
    'several lines, MTEXT keeps rotation and anchor), hatched region -> HATCH (solid, parallel or crossed lines; even-odd loops; a named ANSI pattern is written as its first line family only, as pattern _USER: dashes, further families and the pattern origin are dropped, crossed for ANSI37), unhatched region -> one closed LWPOLYLINE per loop, ' +
    'region with exact curves (arcs, ellipse quarters, Bézier segments) -> HATCH with edge-path boundaries (line, circular arc, elliptic arc, spline edges) instead of polygons, ' +
    'dimension -> a DIMENSION entity (rotated / aligned / angular / diameter / radius) at its evaluated points, with its anonymous block *D<n> (extension and dimension lines, arrowheads, MTEXT), a DIMSTYLE ' +
    'per llull dimension style (text height, arrow size, extension offset / overshoot, decimals, decimal separator, prefix / suffix) and the text override (<> = measurement) for a label or tolerance; `dimensionsAs: "exploded"` writes plain LINEs plus a TEXT instead. Each entity is placed by its position and Z rotation; Z is the plane elevation. Layers keep name, colour, hidden ' +
    'and locked state; an entity colour that differs from its layer is a true colour. $INSUNITS = the document units. Layer names lose the characters ' +
    'DXF forbids (< > / \\ " : ; ? * | = and the backquote become _). Entities on a tilted plane (rotation x or y not 0) and image underlays are skipped ' +
    'with a named warning when `ids` is omitted, and refused when named in `ids`. Returns `data`: { filename, dxf (the file text; --save writes it), ' +
    'version "AC1015", units, entityCount, layers, exported (entity ids), dimensions, skipped: [{ id, kind, reason }] }.',
  params: z.object({
    confirmExportControlled,
    ids: z
      .array(z.string())
      .optional()
      .describe(
        '2D entity ids to export (line, polyline, arc, circle, rectangle, ellipse, spline, point, text, dimension, region). Default: every 2D entity.',
      ),
    dimensionsAs: z
      .enum(['entities', 'exploded'])
      .optional()
      .describe(
        "How dimensions are written: 'entities' (default) = a DIMENSION entity per dimension with its anonymous block and DIMSTYLE; 'exploded' = its extension / dimension lines and arrowheads as LINEs plus the value as a centred TEXT (opens identically in any viewer, not associative; import_dxf brings it back as lines + text).",
      ),
    useSelection: useSelectionField,
  }),
  run: (doc, { confirmExportControlled, ids, useSelection, dimensionsAs }, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_dxf', 'data', confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const chosen = exportSelection(doc, 'export_dxf', ids, useSelection, '2d', 'ids');
    if (selectionRefused(chosen)) return chosen;
    const asEntities = dimensionsAs !== 'exploded';
    const plan = planDraftExport(doc, 'export_dxf', chosen.ids, asEntities ? 'entities' : 'exploded');
    if (isRefusal(plan)) return plan;
    const writer = new Dxf2000Writer();
    for (const item of plan.items) writeDraftItem(writer, item, MM_PER_UNIT[doc.units]);
    const dxf = `${writer.assemble(doc.units)}\n`;
    const layers = writer.layerNames;
    const count = plan.entityIds.length;
    return report(
      doc,
      `DXF R2000 drawing.dxf: ${count} 2D entit${count === 1 ? 'y' : 'ies'} as ${writer.entityCount} DXF entities on ${layers.length} layer(s) (${layers.join(', ')}), units ${doc.units}.` +
        (plan.dimensions > 0
          ? ` ${plan.dimensions} dimension(s) written as ${asEntities ? 'DIMENSION entities with anonymous blocks' : 'lines + text (not associative)'}.`
          : '') +
        skippedNote(plan),
      {
        filename: 'drawing.dxf',
        dxf,
        version: 'AC1015',
        units: doc.units,
        entityCount: writer.entityCount,
        layers,
        exported: plan.entityIds,
        dimensions: plan.dimensions,
        skipped: plan.skipped,
      },
    );
  },
});

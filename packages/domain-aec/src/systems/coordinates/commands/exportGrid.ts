/** `export_grid` (FR-S3P-26): the grid table (rectangular axes, elevation planes, radial grids) as CSV or XLSX. */

import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import { exportRefusal } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { uint8ArrayToBase64 } from '@lib/base64';
import { toCsv } from '@lib/csv';
import { xlsxWrite } from '@lib/xlsxWrite';
import { refuseCoordinates } from '../codes';
import { gridRows } from '../grids/gridExport';
import { GRID_COLUMNS } from '../grids/gridTable';

/**
 * @invariant pure query; lengths are mm; same document gives the same bytes (rows in a fixed order, deterministic XLSX); import_grid reads the file back
 * @failure export-controlled document without the human confirmation -> MAT_EXPORT_CONTROLLED / MAT_HUMAN_GATE; non-mm document -> CRD_UNITS_UNSUPPORTED
 */
export const exportGrid = defineCommand({
  name: 'export_grid',
  description:
    'Export the grids as one table: rectangular grid axes (structural grid lines: label, start, end), elevation planes (name, elevation, system) and radial grids (centre, angles with labels, radii), in mm, ' +
    'as CSV or XLSX (one worksheet). Columns table, name, label, x1, y1, x2, y2, value, system. import_grid reads the same file back. Mm documents only. ' +
    'data = { format, files: [{ fileName, content } | { fileName, base64 }], counts { axes, planes, radialGrids }, rows } (the CLI writes files with --save).',
  annotations: { readOnly: true },
  params: z.object({
    format: z.enum(['csv', 'xlsx']).describe('File format (default csv).').optional(),
    confirmExportControlled,
    fileName: z.string().min(1).max(200).describe('Base file name without extension (default "grids").').optional(),
  }),
  run: (doc, { format, fileName, confirmExportControlled: confirmation }, ctx): CommandResult => {
    const gated = exportRefusal(doc, 'export_grid', 'data', confirmation, ctx);
    if (gated !== null) return gated;
    if (doc.units !== 'mm') return refuseCoordinates(doc, 'export_grid', 'CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const { rows, counts } = gridRows(doc);
    const chosen = format ?? 'csv';
    const base = (fileName ?? 'grids').replace(/[\\/:*?"<>|]/g, '_');
    const file =
      chosen === 'csv'
        ? { fileName: `${base}.csv`, content: toCsv([...GRID_COLUMNS], rows) }
        : {
            fileName: `${base}.xlsx`,
            base64: uint8ArrayToBase64(
              xlsxWrite([{ name: 'Grids', columns: GRID_COLUMNS.map((header) => ({ header, locked: false })), rows }]),
            ),
          };
    return {
      document: doc,
      summary: `Exported ${counts.axes} grid axis/axes, ${counts.planes} elevation plane(s), ${counts.radialGrids} radial grid(s) as ${chosen.toUpperCase()} (${rows.length} row(s)).`,
      affected: [],
      data: { format: chosen, files: [file], counts, rows: rows.length },
    };
  },
});

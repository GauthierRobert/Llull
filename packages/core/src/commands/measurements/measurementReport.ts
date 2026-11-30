/**
 * measurement_report (EN7): the stored measurements as a csv / json / markdown table.
 * @affects []
 * @invariant read-only; values re-read from the geometry now, in document units; data.text is the file `llull --save` writes
 * @failure a requested id that is not stored -> MSR_UNKNOWN, no report
 */

import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { measurementRows } from './measurementRows';
import { formatReport, REPORT_FORMATS } from './reportFormat';
import { measurementRejection } from './refusals';

const EXTENSION = { csv: 'csv', json: 'json', markdown: 'md' } as const;

export const measurementReport = defineCommand({
  name: 'measurement_report',
  annotations: { readOnly: true },
  description:
    'Report the stored measurements (add_measurement) as a table with columns name, id, kind, value, unit, refs, status. Values are re-read from the geometry now, in document units ' +
    '("°" for angles, units² for areas). format: "csv" (default), "json" (full precision) or "markdown". Returns data { format, text, fileName, count }: `llull --save report.csv` writes data.text. ' +
    'Error MSR_UNKNOWN for an id that is not stored. Read-only.',
  params: z.object({
    format: z.enum(REPORT_FORMATS).optional().describe('"csv" (default), "json" or "markdown".'),
    ids: z.array(z.string()).optional().describe('Only these measurement ids, in document order. Default: all.'),
  }),
  run: (doc, { format = 'csv', ids }): CommandResult => {
    const unknown = (ids ?? []).filter((id) => !Object.hasOwn(doc.measurements ?? {}, id));
    if (unknown.length > 0)
      return measurementRejection(
        doc,
        'measurement_report',
        'MSR_UNKNOWN',
        `no measurement ${unknown.map((id) => `'${id}'`).join(', ')}`,
        unknown,
        ['ids'],
      );
    const rows = measurementRows(doc, ids);
    return report(doc, `measurement_report: ${rows.length} measurement(s) as ${format}.`, {
      format,
      text: formatReport(format, rows, doc.displayPrecision),
      fileName: `measurements.${EXTENSION[format]}`,
      count: rows.length,
    });
  },
});

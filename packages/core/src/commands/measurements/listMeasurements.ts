/**
 * list_measurements (EN7): read-only values of the stored measurements, re-read from the geometry now, optionally as a csv / json /
 * markdown table.
 * @affects []
 * @invariant read-only; a measurement whose entity is gone is `dangling`, one that cannot be measured now `invalid`; neither throws
 * @invariant with `format`, data also carries { format, text, fileName, count }; data.text is the file `llull --save` writes
 * @failure a requested id that is not stored -> MSR_UNKNOWN, no rows
 */

import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { measurementRejection } from './refusals';
import { measurementRows } from './measurementRows';
import { formatReport, REPORT_FORMATS } from './reportFormat';

const SUMMARY_ROWS = 20;
const EXTENSION = { csv: 'csv', json: 'json', markdown: 'md' } as const;

export const listMeasurements = defineCommand({
  name: 'list_measurements',
  annotations: { readOnly: true },
  description:
    'List the stored measurements (add_measurement) with the value each reads NOW from its referenced geometry: id, name (label or id), kind, refs, value, unit (document units; "°" for angles, units² for areas), ' +
    'status ("ok", "dangling" = a referenced entity is gone, "invalid" = no longer measurable), vector (points) and problem. Returns data { measurements, units }. ' +
    'With `format` ("csv", "json" full precision, or "markdown") data also carries { format, text, fileName, count }: a table with columns name, id, kind, value, unit, refs, status; ' +
    '`llull --save report.csv` writes data.text. Error MSR_UNKNOWN for an id that is not stored. Read-only.',
  params: z.object({
    ids: z.array(z.string()).optional().describe('Only these measurement ids, in document order. Default: all.'),
    format: z
      .enum(REPORT_FORMATS)
      .optional()
      .describe('Also return the rows as a report file in data.text: "csv", "json" or "markdown". Default: no report text.'),
  }),
  run: (doc, { ids, format }): CommandResult => {
    const unknown = (ids ?? []).filter((id) => !Object.hasOwn(doc.measurements ?? {}, id));
    if (unknown.length > 0)
      return measurementRejection(
        doc,
        'list_measurements',
        'MSR_UNKNOWN',
        `no measurement ${unknown.map((id) => `'${id}'`).join(', ')}`,
        unknown,
        ['ids'],
      );
    const rows = measurementRows(doc, ids);
    const flagged = rows.filter((row) => row.status !== 'ok').length;
    const lines = rows.slice(0, SUMMARY_ROWS).map((row) => `${row.id} ${row.kind} = ${row.display}`);
    const reportData =
      format === undefined
        ? {}
        : {
            format,
            text: formatReport(format, rows, doc.displayPrecision),
            fileName: `measurements.${EXTENSION[format]}`,
            count: rows.length,
          };
    return report(
      doc,
      `list_measurements: ${rows.length} measurement(s)${flagged === 0 ? '' : `, ${flagged} dangling or invalid`}${format === undefined ? '' : ` (${format} report)`}${lines.length === 0 ? '' : `: ${lines.join('; ')}${rows.length > SUMMARY_ROWS ? `; … ${rows.length - SUMMARY_ROWS} more` : ''}`}.`,
      { measurements: rows, units: doc.units, ...reportData },
    );
  },
});

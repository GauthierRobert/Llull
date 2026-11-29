/**
 * list_measurements (EN7): read-only values of the stored measurements, re-read from the geometry now.
 * @affects []
 * @invariant read-only; a measurement whose entity is gone is `dangling`, one that cannot be measured now `invalid`; neither throws
 */

import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { measurementRejection } from './refusals';
import { measurementRows } from './measurementRows';

const SUMMARY_ROWS = 20;

export const listMeasurements = defineCommand({
  name: 'list_measurements',
  annotations: { readOnly: true },
  description:
    'List the stored measurements (add_measurement) with the value each reads NOW from its referenced geometry: id, name (label or id), kind, refs, value, unit (document units; "°" for angles), ' +
    'status ("ok", "dangling" = a referenced entity is gone, "invalid" = no longer measurable), vector (points) and problem. Error MSR_UNKNOWN for an id that is not stored. Read-only.',
  params: z.object({ ids: z.array(z.string()).optional().describe('Only these measurement ids. Default: all.') }),
  run: (doc, { ids }): CommandResult => {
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
    return report(
      doc,
      `list_measurements: ${rows.length} measurement(s)${flagged === 0 ? '' : `, ${flagged} dangling or invalid`}${lines.length === 0 ? '' : `: ${lines.join('; ')}${rows.length > SUMMARY_ROWS ? `; … ${rows.length - SUMMARY_ROWS} more` : ''}`}.`,
      { measurements: rows, units: doc.units },
    );
  },
});

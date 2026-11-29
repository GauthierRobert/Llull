/**
 * list_measurements (EN7): read-only values of the stored measurements, re-read from the geometry now.
 * @affects []
 * @invariant read-only; a measurement whose entity is gone is `dangling`, one that cannot be measured now `invalid`; neither throws
 */

import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { measurementRows } from './measurementRows';

export const listMeasurements = defineCommand({
  name: 'list_measurements',
  annotations: { readOnly: true },
  description:
    'List the stored measurements (add_measurement) with the value each reads NOW from its referenced geometry: id, name (label or id), kind, refs, value, unit (document units; "°" for angles), ' +
    'status ("ok", "dangling" = a referenced entity is gone, "invalid" = no longer measurable), vector (points) and problem. Read-only.',
  params: z.object({ ids: z.array(z.string()).optional().describe('Only these measurement ids. Default: all.') }),
  run: (doc, { ids }): CommandResult => {
    const rows = measurementRows(doc, ids);
    const flagged = rows.filter((row) => row.status !== 'ok').length;
    const lines = rows.map((row) => `${row.id} ${row.kind} = ${row.display}`);
    return report(
      doc,
      `list_measurements: ${rows.length} measurement(s)${flagged === 0 ? '' : `, ${flagged} dangling or invalid`}${lines.length === 0 ? '' : `: ${lines.join('; ')}`}.`,
      { measurements: rows, units: doc.units },
    );
  },
});

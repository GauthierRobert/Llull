/**
 * delete_measurement (EN7): remove stored measurements.
 * @affects doc.measurements (the field is dropped when none remain); affected: []
 * @failure an id that is not a stored measurement -> MSR_UNKNOWN, nothing deleted, document unchanged
 */

import { defineCommand, z } from '../schema';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { measurementRejection } from './refusals';

export const deleteMeasurement = defineCommand({
  name: 'delete_measurement',
  description:
    'Delete stored measurements by id (list_measurements shows them). All-or-nothing: an unknown id (MSR_UNKNOWN) deletes nothing. Returns data.deleted (ids).',
  params: z.object({ ids: z.array(z.string()).min(1).max(1000).describe('Ids of the measurements to delete.') }),
  run: (doc, params): CommandResult => {
    const ids = [...new Set(params.ids)];
    const stored = doc.measurements ?? {};
    const unknown = ids.filter((id) => !Object.hasOwn(stored, id));
    if (unknown.length > 0)
      return measurementRejection(
        doc,
        'delete_measurement',
        'MSR_UNKNOWN',
        `no measurement ${unknown.map((id) => `'${id}'`).join(', ')}`,
        unknown,
        ['ids'],
      );
    const kept = Object.fromEntries(Object.entries(stored).filter(([id]) => !ids.includes(id)));
    const { measurements: _dropped, ...rest } = doc;
    return report(
      Object.keys(kept).length === 0 ? rest : { ...rest, measurements: kept },
      `delete_measurement: deleted ${ids.length} measurement(s) (${ids.join(', ')}); ${Object.keys(kept).length} left.`,
      { deleted: ids },
    );
  },
});

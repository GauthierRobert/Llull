/** `remove_fireproofing` (FR-S3P-17): take fireproofing records off their hosts. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseFireproofing } from './codes';
import { fireproofingRecords, getFireproofing, withFireproofing } from './model';

/**
 * @affects plant.fireproofing.records (removed)
 * @failure an id that is not a record id, a hostId that is not a protected host, or nothing given -> FPR_RECORD_UNKNOWN (nothing removed; ids and hostIds are validated separately)
 */
export const removeFireproofing = defineCommand({
  name: 'remove_fireproofing',
  annotations: { destructive: true },
  description:
    'Remove fireproofing records (add_fireproofing), by record id (ids) and / or by protected host id (hostIds). Nothing is removed unless every id names a record or a protected host.',
  params: z.object({
    ids: z.array(z.string()).describe('Fireproofing record ids.').optional(),
    hostIds: z.array(z.string()).describe('Member / vessel ids whose protection is removed.').optional(),
  }),
  run: (doc, params): CommandResult => {
    const slice = getFireproofing(doc);
    const records = fireproofingRecords(slice);
    const recordIds = new Set(records.map((record) => record.id));
    const hostIds = new Set(records.map((record) => record.hostId));
    const unknown = [...(params.ids ?? []).filter((id) => !recordIds.has(id)), ...(params.hostIds ?? []).filter((id) => !hostIds.has(id))];
    if ((params.ids ?? []).length + (params.hostIds ?? []).length === 0 || unknown.length > 0)
      return refuseFireproofing(
        doc,
        'remove_fireproofing',
        'FPR_RECORD_UNKNOWN',
        unknown.length > 0 ? `no fireproofing record (ids) / protected host (hostIds): ${unknown.join(', ')}` : 'give ids or hostIds',
        unknown,
        unknown.length > 0 ? [(params.ids ?? []).some((id) => unknown.includes(id)) ? 'ids' : 'hostIds'] : ['ids'],
      );
    const doomed = new Set(
      records
        .filter((record) => (params.ids ?? []).includes(record.id) || (params.hostIds ?? []).includes(record.hostId))
        .map((record) => record.id),
    );
    const next = withFireproofing(doc, {
      ...slice,
      records: Object.fromEntries(Object.entries(slice.records).filter(([id]) => !doomed.has(id))),
      order: slice.order.filter((id) => !doomed.has(id)),
    });
    return { document: next, summary: `Removed ${doomed.size} fireproofing record(s) (${[...doomed].join(', ')}).`, affected: [...doomed] };
  },
});

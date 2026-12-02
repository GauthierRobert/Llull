/** `remove_fireproofing` (FR-S3P-17): take fireproofing records off their hosts. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseFireproofing } from './codes';
import { getFireproofing, withFireproofing } from './model';

/**
 * @affects plant.fireproofing.records (removed)
 * @failure no id matches a record or a protected host -> FPR_RECORD_UNKNOWN (nothing removed)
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
    const records = slice.order.flatMap((id) => (Object.hasOwn(slice.records, id) ? [slice.records[id]] : []));
    const wanted = [...(params.ids ?? []), ...(params.hostIds ?? [])];
    const doomed = new Set(
      records.flatMap((record) =>
        record !== undefined && ((params.ids ?? []).includes(record.id) || (params.hostIds ?? []).includes(record.hostId))
          ? [record.id]
          : [],
      ),
    );
    const known = new Set(records.flatMap((record) => (record === undefined ? [] : [record.id, record.hostId])));
    const unknown = wanted.filter((id) => !known.has(id));
    if (wanted.length === 0 || unknown.length > 0)
      return refuseFireproofing(
        doc,
        'remove_fireproofing',
        'FPR_RECORD_UNKNOWN',
        wanted.length === 0 ? 'give ids or hostIds' : `no fireproofing record / host ${unknown.join(', ')}`,
        unknown,
      );
    const next = withFireproofing(doc, {
      ...slice,
      records: Object.fromEntries(Object.entries(slice.records).filter(([id]) => !doomed.has(id))),
      order: slice.order.filter((id) => !doomed.has(id)),
    });
    return { document: next, summary: `Removed ${doomed.size} fireproofing record(s) (${[...doomed].join(', ')}).`, affected: [...doomed] };
  },
});

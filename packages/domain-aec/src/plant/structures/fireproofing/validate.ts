/** Schema of `doc.plant.fireproofing` for load-time validation: shape, then record / order agreement. Hosts that vanished are kept (reconcile drops them on the next command). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../../../systems/shared/orderErrors';
import { FIREPROOFING_CONDITIONS, FIREPROOFING_TYPES } from './model';

const recordSchema = z.object({
  id: z.string(),
  hostId: z.string(),
  type: z.enum(FIREPROOFING_TYPES),
  thicknessMm: z.number().finite().positive(),
  rating: z.string().optional(),
  zoneTopMm: z.number().finite().optional(),
  condition: z.enum(FIREPROOFING_CONDITIONS),
  densityKgM3: z.number().finite().positive(),
  insideSkirt: z.boolean().optional(),
});

const sliceSchema = z.object({ version: z.literal(1), records: z.record(z.string(), recordSchema), order: z.array(z.string()) });

type Slice = z.infer<typeof sliceSchema>;

/** Errors of the raw `plant.fireproofing` value (empty when absent or valid). */
export function fireproofingErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'plant.fireproofing');
  if (shape.length > 0) return shape;
  const slice = raw as Slice;
  const errors = orderErrors('plant.fireproofing', 'record', slice.records, slice.order);
  const holder = new Map<string, string>();
  for (const record of Object.values(slice.records)) {
    const first = holder.get(record.hostId);
    if (first !== undefined)
      errors.push(
        `plant.fireproofing.records.${record.id}.hostId: host ${record.hostId} already has record ${first} (one record per host)`,
      );
    else holder.set(record.hostId, record.id);
  }
  return errors;
}

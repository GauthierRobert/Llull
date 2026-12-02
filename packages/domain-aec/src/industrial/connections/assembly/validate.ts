/** Schema of `doc.plant.steelConnections` for load-time validation: shape, then record / order agreement. Records whose members are gone are kept (reconcile drops them on the next command). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../../../systems/shared/orderErrors';
import { CONNECTION_KINDS, FRAME_TYPES, connectionSlot } from './model';

const finite = z.number().finite();

const connectionSchema = z.object({
  id: z.string(),
  kind: z.enum(CONNECTION_KINDS),
  memberId: z.string(),
  end: z.enum(['start', 'end']),
  supportId: z.string(),
  frameType: z.enum(FRAME_TYPES).optional(),
  gapMm: finite.min(0).optional(),
  boltDiameterMm: finite.positive().optional(),
  cope: z.boolean().optional(),
});

const sliceSchema = z.object({ version: z.literal(1), connections: z.record(z.string(), connectionSchema), order: z.array(z.string()) });

type Slice = z.infer<typeof sliceSchema>;

/** Errors of the raw `plant.steelConnections` value (empty when absent or valid). */
export function steelConnectionsErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'plant.steelConnections');
  if (shape.length > 0) return shape;
  const slice = raw as Slice;
  const errors = orderErrors('plant.steelConnections', 'connection', slice.connections, slice.order);
  const slots = new Map<string, string>();
  for (const connection of Object.values(slice.connections)) {
    if ((connection.kind === 'frame') !== (connection.frameType !== undefined))
      errors.push(`plant.steelConnections.connections.${connection.id}.frameType: required exactly for kind frame`);
    const slot = connectionSlot(connection);
    const first = slots.get(slot);
    if (first !== undefined) errors.push(`plant.steelConnections.connections.${connection.id}: slot ${slot} is already held by ${first}`);
    else slots.set(slot, connection.id);
  }
  return errors;
}

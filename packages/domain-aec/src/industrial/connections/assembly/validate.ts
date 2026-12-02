/** Schema of `doc.plant.steelConnections` for load-time validation: shape, then record / order agreement. Records whose members are gone are kept (reconcile drops them on the next command). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../../../systems/shared/orderErrors';
import { CONNECTION_KINDS, FRAME_TYPES } from './model';

const finite = z.number().finite();
const point3 = z.tuple([finite, finite, finite]);

const detailSchema = z.object({
  plateThicknessMm: finite.positive().optional(),
  plateWidthMm: finite.positive().optional(),
  plateHeightMm: finite.positive().optional(),
  angleLegMm: finite.positive().optional(),
  angleThicknessMm: finite.positive().optional(),
  lengthMm: finite.positive().optional(),
  boltCount: z.number().int().min(0),
  boltDiameterMm: finite.positive(),
  weldLengthMm: finite.min(0),
  massKg: finite.min(0),
  copeRemovedKg: finite.min(0),
});

const connectionSchema = z.object({
  id: z.string(),
  kind: z.enum(CONNECTION_KINDS),
  memberId: z.string(),
  end: z.enum(['start', 'end']),
  supportId: z.string(),
  nodeMm: point3,
  frameType: z.enum(FRAME_TYPES).optional(),
  gapMm: finite.min(0).optional(),
  movedByMm: point3.optional(),
  cope: z.object({ depthMm: finite.positive(), lengthMm: finite.positive() }).optional(),
  detail: detailSchema.optional(),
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
  for (const connection of Object.values(slice.connections))
    if ((connection.kind === 'frame') !== (connection.frameType !== undefined))
      errors.push(`plant.steelConnections.connections.${connection.id}.frameType: required exactly for kind frame`);
  return errors;
}

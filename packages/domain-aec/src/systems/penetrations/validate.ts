/** Schema of `doc.systems.penetrations` for load-time validation: shape, then record / order agreement. Provisions whose service or host is gone are kept (check_penetrations reports them as orphans). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { PROVISION_STATUSES, PROVISION_TYPES, SERVICE_KINDS } from './model';

const finite = z.number().finite();
const point3 = z.tuple([finite, finite, finite]);

const provisionSchema = z.object({
  id: z.string(),
  type: z.enum(PROVISION_TYPES),
  status: z.enum(PROVISION_STATUSES),
  sourceId: z.string(),
  hostId: z.string(),
  serviceKind: z.enum(SERVICE_KINDS),
  crossingKey: z.string(),
  clearanceMm: finite.min(0),
  point: point3,
  axis: point3,
  uAxis: point3,
  shape: z.enum(['round', 'rect']),
  sizeMm: z.tuple([finite.positive(), finite.positive()]),
  sleeveLengthMm: finite.min(0),
  requiredRatingMin: finite.positive().optional(),
  firestop: z.object({ product: z.string(), ratingMin: finite.positive() }).optional(),
  realized: z
    .object({
      kind: z.enum(['slab_opening', 'wall_opening', 'grating_opening', 'member_opening', 'record']),
      hostId: z.string(),
      outline: z
        .array(z.tuple([finite, finite]))
        .min(3)
        .optional(),
      elementId: z.string().optional(),
      hole: z
        .object({ alongMm: finite, acrossMm: finite, widthMm: finite.positive(), heightMm: finite.positive(), round: z.boolean() })
        .optional(),
    })
    .optional(),
  note: z.string().optional(),
});

const sliceSchema = z.object({ version: z.literal(1), provisions: z.record(z.string(), provisionSchema), order: z.array(z.string()) });

type Slice = z.infer<typeof sliceSchema>;

/** Errors of the raw `systems.penetrations` value (empty when absent or valid). */
export function penetrationsErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.penetrations');
  if (shape.length > 0) return shape;
  const slice = raw as Slice;
  return orderErrors('systems.penetrations', 'provision', slice.provisions, slice.order);
}

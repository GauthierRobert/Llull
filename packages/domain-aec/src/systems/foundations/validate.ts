/** Schema of `doc.systems.foundations` for load-time validation (shape and order list; a record whose equipment is gone is kept: it has no body). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { FOUNDATION_TYPES } from './model';

const sliceSchema = z.object({
  version: z.literal(1),
  foundations: z.record(
    z.string(),
    z.object({
      id: z.string(),
      type: z.enum(FOUNDATION_TYPES),
      edgeMm: z.number().finite().min(0),
      heightMm: z.number().finite().positive(),
      boltInsetMm: z.number().finite().min(0),
      groutMm: z.number().finite().min(0),
      rotating: z.boolean(),
      minMassRatio: z.number().finite().positive(),
      densityKgM3: z.number().finite().positive(),
      soilBearingKpa: z.number().finite().positive().optional(),
    }),
  ),
  foundationOrder: z.array(z.string()),
});

/** Errors of the raw `systems.foundations` value (empty when absent or valid). */
export function foundationErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.foundations');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  return orderErrors('systems.foundations', 'foundation', slice.foundations, slice.foundationOrder);
}

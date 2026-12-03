/** Schema of `doc.systems.ports` for load-time validation (shape and order list; a port whose equipment is gone is kept: it no longer resolves). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { PORT_DISCIPLINES } from './model';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

const sliceSchema = z.object({
  version: z.literal(1),
  ports: z.record(
    z.string(),
    z.object({
      id: z.string(),
      equipmentId: z.string(),
      mark: z.string().min(1),
      discipline: z.enum(PORT_DISCIPLINES),
      position: point,
      direction: point,
      section: z
        .union([
          z.object({ shape: z.literal('round'), diameterMm: z.number().positive() }),
          z.object({ shape: z.literal('rect'), widthMm: z.number().positive(), depthMm: z.number().positive() }),
        ])
        .optional(),
      boltHoles: z
        .array(z.tuple([z.number().finite(), z.number().finite()]))
        .min(1)
        .optional(),
    }),
  ),
  order: z.array(z.string()),
});

/** Errors of the raw `systems.ports` value (empty when absent or valid). */
export function servicePortErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.ports');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  const errors = orderErrors('systems', 'port', slice.ports, slice.order).map((error) =>
    error.replace('systems.portOrder', 'systems.ports.order'),
  );
  return errors;
}

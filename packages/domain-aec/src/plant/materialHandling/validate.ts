/** Schema of `doc.systems.materialHandling` for load-time validation (shape, finite numbers, order lists; a chute whose conveyor is gone is kept: it has no body). */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../../systems/shared/orderErrors';

const point3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

const section = z.union([
  z.object({ kind: z.literal('straight'), lengthMm: z.number().finite().positive() }),
  z.object({
    kind: z.literal('curve'),
    curve: z.enum(['convex', 'concave']),
    radiusMm: z.number().finite().positive(),
    angleDeg: z.number().finite().positive(),
  }),
]);

const conveyor = z.object({
  id: z.string(),
  mark: z.string(),
  origin: point3,
  headingDeg: z.number().finite(),
  startSlopeDeg: z.number().finite(),
  sections: z.array(section).min(1).max(500),
  beltWidthMm: z.number().finite().positive(),
  troughDeg: z.number().finite().min(0).max(60),
  idlerSpacingMm: z.number().finite().positive(),
  returnIdlerSpacingMm: z.number().finite().positive(),
  headPulleyDiameterMm: z.number().finite().positive(),
  tailPulleyDiameterMm: z.number().finite().positive(),
  beltSpeedMs: z.number().finite().positive(),
  material: z.string(),
  densityKgM3: z.number().finite().positive(),
  surchargeDeg: z.number().finite().min(0).max(45),
  driveKw: z.number().finite().min(0),
  requiredTph: z.number().finite().positive().optional(),
  tensionN: z.number().finite().positive().optional(),
});

const chute = z.object({
  id: z.string(),
  mark: z.string(),
  fromConveyor: z.string(),
  to: z.union([z.object({ conveyor: z.string(), alongMm: z.number().finite().min(0) }), z.object({ point: point3 })]),
  widthMm: z.number().finite().positive(),
  depthMm: z.number().finite().positive(),
  maxDropMm: z.number().finite().positive(),
  maxImpactDeg: z.number().finite().positive(),
});

const sliceSchema = z.object({
  version: z.literal(1),
  conveyors: z.record(z.string(), conveyor),
  conveyorOrder: z.array(z.string()),
  chutes: z.record(z.string(), chute),
  chuteOrder: z.array(z.string()),
});

/** Errors of the raw `systems.materialHandling` value (empty when absent or valid). */
export function materialHandlingErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.materialHandling');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  return [
    ...orderErrors('systems.materialHandling', 'conveyor', slice.conveyors, slice.conveyorOrder),
    ...orderErrors('systems.materialHandling', 'chute', slice.chutes, slice.chuteOrder),
  ];
}

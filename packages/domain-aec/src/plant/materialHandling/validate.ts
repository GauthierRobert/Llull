/** Schema of `doc.systems.materialHandling` for load-time validation: the same tables and bounds as the commands (belt widths, troughing angles, materials, pitches, sizes), unique non-empty marks, order lists; a chute whose conveyor is gone is kept: it has no body. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../../systems/shared/orderErrors';
import { BELT_WIDTHS_MM, LIMITS, MATERIAL_KEYS, TROUGH_ANGLES_DEG, sectionsLengthMm, type ConveyorSection } from './model';

const finite = z.number().finite();
const coordinate = finite.min(-LIMITS.maxCoordinateMm).max(LIMITS.maxCoordinateMm);
const point3 = z.tuple([coordinate, coordinate, coordinate]);
const between = ([low, high]: readonly [number, number]): z.ZodNumber => finite.min(low).max(high);

const section = z.union([
  z.object({ kind: z.literal('straight'), lengthMm: finite.positive().max(LIMITS.maxPathMm) }),
  z.object({
    kind: z.literal('curve'),
    curve: z.enum(['convex', 'concave']),
    radiusMm: finite.positive().max(LIMITS.maxRadiusMm),
    angleDeg: finite.positive().max(LIMITS.maxCurveDeg),
  }),
]);

const conveyor = z
  .object({
    id: z.string().min(1),
    mark: z.string().min(1),
    origin: point3,
    headingDeg: finite.min(-1e6).max(1e6),
    startSlopeDeg: finite.min(-LIMITS.maxSlopeDeg).max(LIMITS.maxSlopeDeg),
    sections: z.array(section).min(1).max(500),
    beltWidthMm: finite.refine((value) => BELT_WIDTHS_MM.includes(value), 'not a standard belt width'),
    troughDeg: finite.refine(
      (value) => (TROUGH_ANGLES_DEG as readonly number[]).includes(value),
      'not a troughing angle of the 3-roll idler table',
    ),
    idlerSpacingMm: between(LIMITS.carryPitchMm),
    returnIdlerSpacingMm: between(LIMITS.returnPitchMm),
    headPulleyDiameterMm: between(LIMITS.pulleyMm),
    tailPulleyDiameterMm: between(LIMITS.pulleyMm),
    beltSpeedMs: between(LIMITS.speedMs),
    material: z.enum(MATERIAL_KEYS),
    densityKgM3: finite.positive().max(20000),
    surchargeDeg: finite.min(0).max(45),
    driveKw: finite.min(0).max(LIMITS.maxDriveKw),
    requiredTph: finite.positive().max(LIMITS.maxTph).optional(),
    tensionN: finite.positive().max(LIMITS.maxTensionN).optional(),
  })
  .refine((record) => sectionsLengthMm(record.sections as ConveyorSection[]) <= LIMITS.maxPathMm, {
    message: 'the path is longer than the supported maximum',
  });

const chute = z.object({
  id: z.string().min(1),
  mark: z.string().min(1),
  fromConveyor: z.string(),
  to: z.union([z.object({ conveyor: z.string(), alongMm: finite.min(0).max(LIMITS.maxPathMm) }), z.object({ point: point3 })]),
  widthMm: finite.positive().max(20000),
  depthMm: finite.positive().max(20000),
  maxDropMm: finite.positive().max(1e6),
  maxImpactDeg: finite.positive().max(90),
});

const sliceSchema = z.object({
  version: z.literal(1),
  conveyors: z.record(z.string(), conveyor),
  conveyorOrder: z.array(z.string()),
  chutes: z.record(z.string(), chute),
  chuteOrder: z.array(z.string()),
});

/** Marks used twice among `records`, and marks equal to the id of another record. */
function markErrors(label: string, records: Readonly<Record<string, { readonly id: string; readonly mark: string }>>): string[] {
  const errors: string[] = [];
  const seen = new Map<string, string>();
  for (const record of Object.values(records)) {
    const other = seen.get(record.mark);
    if (other !== undefined) errors.push(`systems.materialHandling.${label}: mark ${record.mark} is used by ${other} and ${record.id}`);
    seen.set(record.mark, record.id);
    if (record.mark !== record.id && Object.hasOwn(records, record.mark))
      errors.push(`systems.materialHandling.${label}: mark ${record.mark} of ${record.id} is the id of another record`);
  }
  return errors;
}

/** Errors of the raw `systems.materialHandling` value (empty when absent or valid). */
export function materialHandlingErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.materialHandling');
  if (shape.length > 0) return shape;
  const slice = raw as z.infer<typeof sliceSchema>;
  return [
    ...orderErrors('systems.materialHandling', 'conveyor', slice.conveyors, slice.conveyorOrder),
    ...orderErrors('systems.materialHandling', 'chute', slice.chutes, slice.chuteOrder),
    ...markErrors('conveyors', slice.conveyors),
    ...markErrors('chutes', slice.chutes),
  ];
}

/**
 * add_measurement (EN7): store a measurement whose value is re-read from the referenced geometry.
 * @affects doc.measurements; affected: []
 * @invariant the value is never stored (list_measurements / measurement_report re-read it), so moving a referenced entity updates it
 * @invariant ids: a new measurement gets a step-scoped `msr-<step>.<k>` id
 * @invariant on history replay a ref whose entity is gone is stored as dangling instead of refused
 * @failure wrong number of refs for the kind -> MSR_REFS; unknown entity -> MSR_REF_UNKNOWN; refs not measurable now -> MSR_INVALID; too many -> MSR_LIMIT; document unchanged
 */

import { MAX_LABEL_LENGTH, MAX_MEASUREMENTS, MEASUREMENT_ARITY, MEASUREMENT_KINDS, type Measurement } from '../../model/measurements';
import type { CadDocument } from '../../model/types';
import { evaluateMeasurement, type MeasurementReading } from '../../geometry/measurementReading';
import { nextId } from '../../lib/id';
import { defineCommand, vec3, z } from '../schema';
import { formatMeasurementValue } from './measurementRows';
import { report } from '../noop';
import type { CommandResult } from '../types';
import { measurementRejection } from './refusals';

const refSchema = z.union([
  z.object({ entityId: z.string().describe('Id of an entity: its bounding-box centre is the location, or its own geometry is measured.') }),
  z.object({ point: vec3('Fixed world-space point [x, y, z].') }),
]);

function stored(doc: CadDocument, measurement: Measurement, reading: MeasurementReading): CommandResult {
  return report(
    { ...doc, measurements: { ...doc.measurements, [measurement.id]: measurement } },
    `add_measurement: ${measurement.id} ${measurement.kind}${measurement.label === undefined ? '' : ` '${measurement.label}'`} = ${formatMeasurementValue(doc, reading)}.`,
    { measurementId: measurement.id, value: reading.value, unit: reading.unit },
  );
}

export const addMeasurement = defineCommand({
  name: 'add_measurement',
  description:
    'Store a persistent measurement. Its value is never stored: list_measurements / measurement_report re-read it from the referenced geometry, so it follows the entities ' +
    'when they move or change (a deleted entity makes it "dangling", never an error). `refs` are {entityId} (a plain entity id; instance-array member refs like arr-1#3 are not accepted: detach_array_instances first or use a {point}) or {point:[x,y,z]}. Kinds: "distance" (2 refs: entity centres and / or points; ' +
    'document units), "angle" (3 locations vertex, arm1, arm2, or 2 refs that are line entities; degrees), "area" (1 closed 2D shape, region or surface sheet; units²), ' +
    '"perimeter" (1 line, polyline, rectangle, circle, arc or region; units), "radius" (1 circle, arc, sphere or cylinder), "point" (1 location; value = distance from the origin, vector = [x,y,z]). ' +
    'During history replay a ref whose entity is gone is stored as dangling instead of refused. Errors: MSR_REFS, MSR_REF_UNKNOWN, MSR_INVALID, MSR_LIMIT. Returns data.measurementId, value, unit.',
  params: z.object({
    kind: z.enum(MEASUREMENT_KINDS).describe('What is measured: distance, angle, area, perimeter, radius or point.'),
    refs: z
      .array(refSchema)
      .max(3)
      .describe('The references measured, in order; the count depends on the kind (see the command description).'),
    label: z.string().max(MAX_LABEL_LENGTH).optional().describe('Optional name shown in lists and reports.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { kind, refs, label } = params;
    const fail = (code: string, message: string): CommandResult =>
      measurementRejection(doc, 'add_measurement', code, message, [], ['refs']);
    const arity = MEASUREMENT_ARITY[kind];
    if (refs.length < arity.min || refs.length > arity.max)
      return fail(
        'MSR_REFS',
        `${kind} takes ${arity.min === arity.max ? arity.min : `${arity.min} or ${arity.max}`} ref(s), got ${refs.length}`,
      );
    if (Object.keys(doc.measurements ?? {}).length >= MAX_MEASUREMENTS)
      return fail('MSR_LIMIT', `the document already has ${MAX_MEASUREMENTS} measurements`);
    const measurement: Measurement = { id: nextId('msr'), kind, refs, ...(label === undefined ? {} : { label }) };
    const reading = evaluateMeasurement(doc, measurement);
    // Replay re-runs recorded steps: a creator suppressed now leaves the ref missing, and the measurement is kept as dangling (as after delete_entities).
    if (reading.status === 'dangling' && ctx?.replaying === true) return stored(doc, measurement, reading);
    if (reading.status !== 'ok')
      return fail(reading.status === 'dangling' ? 'MSR_REF_UNKNOWN' : 'MSR_INVALID', reading.problem ?? 'not measurable');
    return stored(doc, measurement, reading);
  },
});

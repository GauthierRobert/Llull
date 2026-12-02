/** Schema of `doc.systems.coordinates` for load-time validation: shape, then references (plane / grid -> system). Malformed slices are rejected, never repaired. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { own } from '../shared/own';

const finite = z.number().finite();
const point3 = z.tuple([finite, finite, finite]);
const point2 = z.tuple([finite, finite]);
const record = <T extends z.ZodType>(value: T): z.ZodRecord<z.ZodString, T> => z.record(z.string(), value);

const sliceSchema = z.object({
  version: z.literal(1),
  systems: record(
    z.object({
      id: z.string(),
      name: z.string().min(1),
      origin: point3,
      rotationDegCcw: finite,
      axisNames: z.tuple([z.string(), z.string(), z.string()]),
    }),
  ),
  systemOrder: z.array(z.string()),
  planes: record(z.object({ id: z.string(), name: z.string().min(1), elevationMm: finite, system: z.string().optional() })),
  planeOrder: z.array(z.string()),
  grids: record(
    z.object({
      id: z.string(),
      name: z.string().min(1),
      centre: point2,
      anglesDeg: z.array(finite),
      radiiMm: z.array(finite.positive()),
      labels: z.array(z.string()).optional(),
      system: z.string().optional(),
    }),
  ),
  gridOrder: z.array(z.string()),
});

type Slice = z.infer<typeof sliceSchema>;

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.coordinates';
  const errors = [
    ...orderErrors(root, 'system', slice.systems, slice.systemOrder),
    ...orderErrors(root, 'plane', slice.planes, slice.planeOrder),
    ...orderErrors(root, 'grid', slice.grids, slice.gridOrder),
  ];
  for (const plane of Object.values(slice.planes))
    if (plane.system !== undefined && own(slice.systems, plane.system) === undefined)
      errors.push(`${root}.planes.${plane.id}.system: ${plane.system} does not exist`);
  for (const grid of Object.values(slice.grids)) {
    if (grid.system !== undefined && own(slice.systems, grid.system) === undefined)
      errors.push(`${root}.grids.${grid.id}.system: ${grid.system} does not exist`);
    if (grid.labels !== undefined && grid.labels.length !== grid.anglesDeg.length)
      errors.push(`${root}.grids.${grid.id}.labels: ${grid.labels.length} label(s) for ${grid.anglesDeg.length} angle(s)`);
  }
  return errors;
}

/** Errors of the raw `systems.coordinates` value (empty when absent or valid). */
export function coordinatesErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.coordinates');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}

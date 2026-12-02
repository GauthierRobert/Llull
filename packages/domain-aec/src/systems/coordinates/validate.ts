/** Schema of `doc.systems.coordinates` for load-time validation: shape, then references (plane / grid -> system). Malformed slices are rejected, never repaired. */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { MAP_FRAME, MAX_RADIAL_LINES } from './model';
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
      anglesDeg: z.array(finite).max(MAX_RADIAL_LINES),
      radiiMm: z.array(finite.positive()).max(MAX_RADIAL_LINES),
      labels: z.array(z.string()).max(MAX_RADIAL_LINES).optional(),
      system: z.string().optional(),
    }),
  ),
  gridOrder: z.array(z.string()),
  ships: record(
    z.object({
      id: z.string(),
      name: z.string().min(1),
      origin: point3,
      rotationDegCcw: finite,
      axes: z.object({ x: z.enum(['forward', 'aft']), y: z.enum(['port', 'starboard']), z: z.enum(['up', 'down']) }),
      spacing: z
        .array(z.object({ fromFrame: finite, spacingMm: finite.positive() }))
        .min(1)
        .max(1000)
        .refine(
          (rows) =>
            rows[0]?.fromFrame === 0 && rows.every((row, index) => index === 0 || row.fromFrame > (rows[index - 1]?.fromFrame ?? 0)),
          'spacing rows start at frame 0 and increase',
        ),
      prefix: z.string(),
    }),
  ).optional(),
  shipOrder: z.array(z.string()).optional(),
  alignments: record(
    z.object({
      id: z.string(),
      name: z.string().min(1),
      start: point2,
      startStation: finite,
      azimuthDeg: finite,
      segments: z
        .array(
          z.union([
            z.object({ kind: z.literal('line'), length: finite.positive() }),
            z.object({ kind: z.literal('arc'), length: finite.positive(), radius: finite.positive(), turn: z.enum(['left', 'right']) }),
          ]),
        )
        .max(10000),
      civilAlignment: z.string().optional(),
    }),
  ).optional(),
  alignmentOrder: z.array(z.string()).optional(),
  map: z
    .object({
      eastings: finite,
      northings: finite,
      height: finite,
      xAxisAbscissa: finite,
      xAxisOrdinate: finite,
      scale: finite.positive(),
      epsg: z.number().int().positive().optional(),
      crsName: z.string().optional(),
    })
    .refine((map) => Math.abs(Math.hypot(map.xAxisAbscissa, map.xAxisOrdinate) - 1) < 1e-9, 'the x axis vector is not a unit vector')
    .optional(),
  active: z.string().optional(),
});

type Slice = z.infer<typeof sliceSchema>;

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.coordinates';
  const errors = [
    ...orderErrors(root, 'system', slice.systems, slice.systemOrder),
    ...orderErrors(root, 'plane', slice.planes, slice.planeOrder),
    ...orderErrors(root, 'grid', slice.grids, slice.gridOrder),
    ...orderErrors(root, 'ship', slice.ships ?? {}, slice.shipOrder ?? []),
    ...orderErrors(root, 'alignment', slice.alignments ?? {}, slice.alignmentOrder ?? []),
  ];
  const { active } = slice;
  if (
    active !== undefined &&
    active !== MAP_FRAME &&
    ![slice.systems, slice.ships ?? {}, slice.alignments ?? {}].some(
      (frames: Readonly<Record<string, { readonly id: string }>>) => own(frames, active) !== undefined,
    )
  )
    errors.push(`${root}.active: ${active} is not a frame id`);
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

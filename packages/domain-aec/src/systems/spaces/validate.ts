/** Schema of `doc.systems.spaces` for load-time validation: shape, then references (parent -> space). Dangling hosts are kept (check_spaces reports them). Malformed slices are rejected, never repaired. */

import { appendAll } from '@lib/appendAll';
import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { orderErrors } from '../shared/orderErrors';
import { own } from '../shared/own';
import {
  DUST_GROUPS,
  DUST_ZONES,
  GAS_GROUPS,
  MAX_PATH_POINTS,
  MAX_SURFACE_TEMP_C,
  PROTECTION_TYPES,
  SPACE_KINDS,
  T_CLASSES,
} from './model';

const finite = z.number().finite();
const point3 = z.tuple([finite, finite, finite]);
const point2 = z.tuple([finite, finite]);

const shapeSchema = z.union([
  z.object({ box: z.object({ min: point3, max: point3 }) }),
  z.object({ prism: z.object({ polygon: z.array(point2).min(3).max(MAX_PATH_POINTS), zMin: finite, zMax: finite }) }),
  z.object({
    path: z.object({
      polyline: z.array(point2).min(2).max(MAX_PATH_POINTS),
      width: finite.positive().max(1e7),
      zMin: finite,
      zMax: finite,
    }),
  }),
]);

const spaceSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  kind: z.enum(SPACE_KINDS),
  shape: shapeSchema.optional(),
  parentId: z.string().optional(),
  attachedTo: z
    .object({ objectId: z.string(), offset: point3, size: z.tuple([finite.positive(), finite.positive(), finite.positive()]) })
    .optional(),
  hazard: z
    .union([
      z
        .object({ zone: z.union([z.literal(0), z.literal(1), z.literal(2)]), gasGroup: z.enum(GAS_GROUPS), tClass: z.enum(T_CLASSES) })
        .strict(),
      z
        .object({
          zone: z.union([z.literal(DUST_ZONES[0]), z.literal(DUST_ZONES[1]), z.literal(DUST_ZONES[2])]),
          dustGroup: z.enum(DUST_GROUPS),
          maxSurfaceTempC: z.number().finite().positive().max(MAX_SURFACE_TEMP_C),
        })
        .strict(),
    ])
    .optional(),
});

const sliceSchema = z.object({
  version: z.literal(1),
  spaces: z.record(z.string(), spaceSchema),
  spaceOrder: z.array(z.string()),
  ratings: z.record(
    z.string(),
    z.object({
      category: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      dustCategory: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
      gasGroup: z.enum(GAS_GROUPS).optional(),
      tClass: z.enum(T_CLASSES).optional(),
      dustGroup: z.enum(DUST_GROUPS).optional(),
      maxSurfaceTempC: z.number().finite().positive().max(MAX_SURFACE_TEMP_C).optional(),
      protection: z.array(z.enum(PROTECTION_TYPES)).max(PROTECTION_TYPES.length).optional(),
    }),
  ),
});

type Slice = z.infer<typeof sliceSchema>;

/** Whether walking the parents of `spaceId` comes back to it. */
function inParentCycle(slice: Slice, spaceId: string): boolean {
  const seen = new Set<string>();
  let current = own(slice.spaces, spaceId)?.parentId;
  while (current !== undefined) {
    if (current === spaceId) return true;
    if (seen.has(current)) return false;
    seen.add(current);
    current = own(slice.spaces, current)?.parentId;
  }
  return false;
}

/** Errors of a path shape: z range and distinct consecutive points. */
function pathErrors(path: string, shape: Slice['spaces'][string]['shape']): string[] {
  if (shape === undefined || !('path' in shape)) return [];
  const { polyline, zMin, zMax } = shape.path;
  const errors: string[] = [];
  if (zMax <= zMin) errors.push(`${path}.shape.path: zMax must be above zMin`);
  const repeated = polyline.some((point, index) => {
    const before = polyline[index - 1];
    return before !== undefined && Math.hypot(point[0] - before[0], point[1] - before[1]) < 1e-6;
  });
  if (repeated) errors.push(`${path}.shape.path.polyline: consecutive points must differ`);
  return errors;
}

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.spaces';
  const errors = orderErrors(root, 'space', slice.spaces, slice.spaceOrder);
  for (const space of Object.values(slice.spaces)) {
    const path = `${root}.spaces.${space.id}`;
    if ((space.shape === undefined) === (space.attachedTo === undefined))
      errors.push(`${path}: exactly one of shape and attachedTo is required`);
    appendAll(errors, pathErrors(path, space.shape));
    if (space.parentId !== undefined && own(slice.spaces, space.parentId) === undefined)
      errors.push(`${path}.parentId: space ${space.parentId} does not exist`);
    else if (inParentCycle(slice, space.id)) errors.push(`${path}.parentId: the space is its own ancestor`);
    if ((space.kind === 'hazardous') !== (space.hazard !== undefined)) errors.push(`${path}.hazard: required exactly for kind hazardous`);
  }
  for (const [id, rating] of Object.entries(slice.ratings)) {
    if ((rating.gasGroup === undefined) !== (rating.tClass === undefined))
      errors.push(`${root}.ratings.${id}: gasGroup and tClass go together`);
    if ((rating.dustGroup === undefined) !== (rating.maxSurfaceTempC === undefined))
      errors.push(`${root}.ratings.${id}: dustGroup and maxSurfaceTempC go together`);
    if (rating.gasGroup === undefined && rating.dustGroup === undefined)
      errors.push(`${root}.ratings.${id}: rated for neither gas nor dust`);
  }
  return errors;
}

/** Errors of the raw `systems.spaces` value (empty when absent or valid). */
export function spacesErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.spaces');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}

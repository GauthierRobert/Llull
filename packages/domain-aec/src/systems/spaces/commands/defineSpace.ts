/** `define_space` (FR-S3P-22): a named volume (box or extruded polygon) of a kind, in a hierarchy, optionally given in a local coordinate system. */

import { defineCommand, vec2, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec2, Vec3 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { nextId } from '@lib/id';
import { polygonArea, selfIntersects } from '@lib/polygon';
import { findNamed, getCoordinates, type CoordinateSystem } from '../../coordinates/model';
import { toWorld } from '../../coordinates/frame';
import { refuseSpaces } from '../codes';
import { spaceSummary, volumeOf, type Volume } from '../volume';
import { GAS_GROUPS, SPACE_KINDS, T_CLASSES, findSpace, getSpaces, withSpaces, type Hazard, type Space, type SpaceShape } from '../model';

const MIN_AREA_MM2 = 1e-6;

export const hazardParam = z
  .object({
    zone: z
      .union([z.literal(0), z.literal(1), z.literal(2)])
      .describe('IEC 60079-10-1 zone: 0 (continuous), 1 (likely in normal operation), 2 (unlikely).'),
    gasGroup: z.enum(GAS_GROUPS).describe('Gas group IIA, IIB or IIC (IIC is the most onerous).'),
    tClass: z.enum(T_CLASSES).describe('Required temperature class T1..T6 (a higher number tolerates a lower surface temperature).'),
  })
  .describe('Hazardous-area classification; required for kind hazardous, refused for other kinds.');

/** The shape of a box / prism given in `frame` (world when undefined), or why it is empty. */
function worldShape(
  box: { min: Vec3; max: Vec3 } | undefined,
  prism: { polygon: Vec2[]; zMin: number; zMax: number } | undefined,
  frame: CoordinateSystem | undefined,
): SpaceShape | string {
  const lift = (point: Vec2): Vec2 =>
    frame === undefined ? point : (toWorld(frame, [point[0], point[1], 0]).slice(0, 2) as unknown as Vec2);
  const dz = frame?.origin[2] ?? 0;
  if (box !== undefined) {
    const [min, max] = [box.min, box.max];
    if ([0, 1, 2].some((axis) => (max[axis] as number) - (min[axis] as number) <= 0))
      return 'the box has a zero or negative extent (min must be below max on every axis)';
    const corners = [lift([min[0], min[1]]), lift([max[0], min[1]]), lift([max[0], max[1]]), lift([min[0], max[1]])];
    const [zMin, zMax] = [min[2] + dz, max[2] + dz];
    const onAxes = frame === undefined || Math.abs(Math.sin((frame.rotationDegCcw * Math.PI) / 90)) < 1e-12;
    if (onAxes) {
      const [xs, ys] = [corners.map((p) => p[0]), corners.map((p) => p[1])];
      return { box: { min: [minOf(xs), minOf(ys), zMin], max: [maxOf(xs), maxOf(ys), zMax] } };
    }
    return { prism: { polygon: corners, zMin, zMax } };
  }
  const given = prism as { polygon: Vec2[]; zMin: number; zMax: number };
  if (given.zMax - given.zMin <= 0) return 'the prism has zMax <= zMin';
  if (Math.abs(polygonArea(given.polygon)) < MIN_AREA_MM2) return 'the prism polygon has zero area';
  if (selfIntersects(given.polygon)) return 'the prism polygon crosses itself';
  return { prism: { polygon: given.polygon.map(lift), zMin: given.zMin + dz, zMax: given.zMax + dz } };
}

/**
 * @affects systems.spaces.spaces[new id]
 * @invariant a frame is applied once: the stored shape is in world mm (a box in a rotated frame becomes a prism); ids are step-scoped (`space-<step>.<k>`)
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; both / neither of box and prism -> SPC_SHAPE_INVALID; zero extent / area -> SPC_EMPTY_VOLUME; unknown parent -> SPC_PARENT_UNKNOWN; duplicate name -> SPC_NAME_DUPLICATE; hazardous without hazard (or hazard on another kind) -> SPC_HAZARD_MISSING; unknown frame -> SPC_FRAME_UNKNOWN
 */
export const defineSpace = defineCommand({
  name: 'define_space',
  description:
    `Define a named space (volume): kind ${SPACE_KINDS.join(' | ')}; a box { min [x, y, z], max [x, y, z] } or an extruded polygon prism { polygon [[x, y], ...], zMin, zMax } in mm; ` +
    'optional parentId (an existing space, for a hierarchy: area > zone), hazard (required for kind hazardous) and frame (id or name of a coordinate system: the shape is given in that frame and converted once to world; a box in a rotated frame becomes a prism). ' +
    'Query members with space_contents, check with check_spaces / check_hazardous_areas. Mm documents only. Returns data.space { id, name, kind, centre, min, max } (world extent).',
  params: z.object({
    name: z.string().min(1).describe('Unique space name, e.g. "AREA-200".'),
    kind: z
      .enum(SPACE_KINDS)
      .describe(
        'area / zone / drawing_volume: grouping; keep_out, maintenance, operation, lifting: must stay free; escape: route that must stay clear; hazardous: classified area.',
      ),
    box: z
      .object({ min: vec3('Minimum corner [x, y, z], mm.'), max: vec3('Maximum corner [x, y, z], mm.') })
      .describe('Axis-aligned box (give box or prism).')
      .optional(),
    prism: z
      .object({
        polygon: z.array(vec2('Vertex [x, y], mm.')).min(3).max(10000).describe('Plan polygon, 3+ vertices, not self-crossing.'),
        zMin: z.number().describe('Bottom of the prism, mm.'),
        zMax: z.number().describe('Top of the prism, mm (> zMin).'),
      })
      .describe('Extruded polygon (give box or prism).')
      .optional(),
    parentId: z.string().describe('Id or name of the parent space (hierarchy).').optional(),
    hazard: hazardParam.optional(),
    frame: z.string().describe('Id or name of a coordinate system the box / prism is given in (default world).').optional(),
  }),
  run: (doc, { name, kind, box, prism, parentId, hazard, frame: frameRef }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseSpaces(doc, 'define_space', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    if ((box === undefined) === (prism === undefined))
      return fail('SPC_SHAPE_INVALID', 'give exactly one of box and prism', [], ['box', 'prism']);
    const slice = getSpaces(doc);
    if (Object.values(slice.spaces).some((space) => space.name === name))
      return fail('SPC_NAME_DUPLICATE', `a space "${name}" exists`, [], ['name']);
    if ((kind === 'hazardous') !== (hazard !== undefined))
      return fail(
        'SPC_HAZARD_MISSING',
        kind === 'hazardous'
          ? 'a hazardous space needs hazard { zone, gasGroup, tClass }'
          : `hazard is only for kind hazardous, not ${kind}`,
        [],
        ['hazard'],
      );
    const parent = parentId === undefined ? undefined : findSpace(slice, parentId);
    if (parentId !== undefined && parent === undefined)
      return fail('SPC_PARENT_UNKNOWN', `no space "${parentId}"`, [parentId], ['parentId']);
    const coordinates = getCoordinates(doc);
    const frame = frameRef === undefined ? undefined : findNamed(coordinates.systems, coordinates.systemOrder, frameRef);
    if (frameRef !== undefined && frame === undefined)
      return fail('SPC_FRAME_UNKNOWN', `no coordinate system "${frameRef}"`, [frameRef], ['frame']);
    const shape = worldShape(box, prism, frame);
    if (typeof shape === 'string') return fail('SPC_EMPTY_VOLUME', shape, [], [box === undefined ? 'prism' : 'box']);
    const space: Space = {
      id: nextId('space'),
      name,
      kind,
      shape,
      ...(parent === undefined ? {} : { parentId: parent.id }),
      ...(hazard === undefined ? {} : { hazard: hazard as Hazard }),
    };
    const volume = volumeOf(doc, space) as Volume;
    const extent = 'box' in shape ? shape.box : undefined;
    return {
      document: withSpaces(doc, { ...slice, spaces: { ...slice.spaces, [space.id]: space }, spaceOrder: [...slice.spaceOrder, space.id] }),
      summary: `Defined ${kind} space ${name} (${space.id})${parent === undefined ? '' : ` in ${parent.name}`}${extent === undefined ? ' as a prism' : `: [${extent.min.join(', ')}] .. [${extent.max.join(', ')}] mm`}.`,
      affected: [space.id],
      data: { space: spaceSummary(space, volume) },
    };
  },
});

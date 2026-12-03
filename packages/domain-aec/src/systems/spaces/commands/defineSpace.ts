/** `define_space` (FR-S3P-22): a named volume (box or extruded polygon) of a kind, in a hierarchy, optionally given in a local coordinate system. */

import { defineCommand, vec2, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec2, Vec3 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { nextId } from '@lib/id';
import { polygonArea, selfIntersects } from '@lib/polygon';
import type { ResolvedFrame } from '../../coordinates/frames';
import { frameNote, inputFrame } from '../../coordinates/inputFrame';
import { RELATIVE_ENTRY_HINT, relativePointSchema, resolvePointList } from '../../coordinates/relativeEntry';
import { refuseSpaces } from '../codes';
import { hazardOf } from '../hazard';
import { spaceSummary, volumeOf, type Volume } from '../volume';
import {
  DUST_GROUPS,
  GAS_GROUPS,
  MAX_PATH_POINTS,
  SPACE_KINDS,
  T_CLASSES,
  findSpace,
  getSpaces,
  withSpaces,
  type Space,
  type SpaceShape,
} from '../model';

const MIN_AREA_MM2 = 1e-6;

export const hazardParam = z
  .object({
    zone: z
      .union([z.literal(0), z.literal(1), z.literal(2), z.literal(20), z.literal(21), z.literal(22)])
      .describe(
        'Gas zone (IEC 60079-10-1): 0 (continuous), 1 (likely in normal operation), 2 (unlikely); dust zone (IEC 60079-10-2): 20 (cloud present continuously or for long periods), 21 (likely in normal operation), 22 (unlikely, short periods).',
      ),
    gasGroup: z.enum(GAS_GROUPS).describe('Gas zones: gas group IIA, IIB or IIC (IIC is the most onerous).').optional(),
    tClass: z
      .enum(T_CLASSES)
      .describe('Gas zones: required temperature class T1..T6 (a higher number tolerates a lower surface temperature).')
      .optional(),
    dustGroup: z
      .enum(DUST_GROUPS)
      .describe('Dust zones: dust group IIIA (flyings), IIIB (non-conductive dust) or IIIC (conductive dust, the most onerous).')
      .optional(),
    maxSurfaceTempC: z
      .number()
      .describe(
        'Dust zones: highest equipment surface temperature allowed, degrees C (> 0, from the dust ignition temperatures, IEC 60079-14).',
      )
      .optional(),
  })
  .describe(
    'Hazardous-area classification; required for kind hazardous, refused for other kinds. Gas zones 0 / 1 / 2 take gasGroup and tClass, dust zones 20 / 21 / 22 take dustGroup and maxSurfaceTempC.',
  );

const AXIS_TOLERANCE_MM = 1e-9;

/** The shape of a box / prism given in `frame` (world when null), or why it is empty. */
function worldShape(
  box: { min: Vec3; max: Vec3 } | undefined,
  prism: { polygon: Vec2[]; zMin: number; zMax: number } | undefined,
  frame: ResolvedFrame | null,
): SpaceShape | string {
  const lift = (point: Vec2): Vec2 => (frame === null ? point : (frame.toWorld([point[0], point[1], 0])?.slice(0, 2) as unknown as Vec2));
  const lifted = (z: number): number => (frame === null ? z : (frame.toWorld([0, 0, z])?.[2] as number));
  if (box !== undefined) {
    const [min, max] = [box.min, box.max];
    if ([0, 1, 2].some((axis) => (max[axis] as number) - (min[axis] as number) <= 0))
      return 'the box has a zero or negative extent (min must be below max on every axis)';
    const corners = [lift([min[0], min[1]]), lift([max[0], min[1]]), lift([max[0], max[1]]), lift([min[0], max[1]])];
    const [zA, zB] = [lifted(min[2]), lifted(max[2])];
    const [zMin, zMax] = [Math.min(zA, zB), Math.max(zA, zB)];
    const [c0, c1, c2] = [corners[0] as Vec2, corners[1] as Vec2, corners[2] as Vec2];
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= AXIS_TOLERANCE_MM;
    const onAxes = frame === null || (near(c0[1], c1[1]) && near(c1[0], c2[0])) || (near(c0[0], c1[0]) && near(c1[1], c2[1]));
    if (onAxes) {
      const [xs, ys] = [corners.map((p) => p[0]), corners.map((p) => p[1])];
      return { box: { min: [minOf(xs), minOf(ys), zMin], max: [maxOf(xs), maxOf(ys), zMax] } };
    }
    return { prism: { polygon: polygonArea(corners) < 0 ? corners.reverse() : corners, zMin, zMax } };
  }
  const given = prism as { polygon: Vec2[]; zMin: number; zMax: number };
  if (given.zMax - given.zMin <= 0) return 'the prism has zMax <= zMin';
  if (Math.abs(polygonArea(given.polygon)) < MIN_AREA_MM2) return 'the prism polygon has zero area';
  if (selfIntersects(given.polygon)) return 'the prism polygon crosses itself';
  const [zA, zB] = [lifted(given.zMin), lifted(given.zMax)];
  const polygon = given.polygon.map(lift);
  const flipped = frame !== null && polygonArea(polygon) * polygonArea(given.polygon) < 0;
  return { prism: { polygon: flipped ? polygon.reverse() : polygon, zMin: Math.min(zA, zB), zMax: Math.max(zA, zB) } };
}

/**
 * @affects systems.spaces.spaces[new id]
 * @invariant a frame is applied once: the stored shape is in world mm (a box in a rotated frame becomes a prism); ids are step-scoped (`space-<step>.<k>`)
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; both / neither of box and prism -> SPC_SHAPE_INVALID; zero extent / area -> SPC_EMPTY_VOLUME; unknown parent -> SPC_PARENT_UNKNOWN; duplicate name -> SPC_NAME_DUPLICATE; hazardous without hazard (or hazard on another kind) -> SPC_HAZARD_MISSING; unknown frame -> SPC_FRAME_UNKNOWN; an alignment frame (explicit or active) -> SPC_FRAME_UNSUPPORTED
 */
export const defineSpace = defineCommand({
  name: 'define_space',
  description:
    `Define a named space (volume): kind ${SPACE_KINDS.join(' | ')}; a box { min [x, y, z], max [x, y, z] } or an extruded polygon prism { polygon [[x, y], ...], zMin, zMax } in mm; ` +
    'optional parentId (an existing space, for a hierarchy: area > zone), hazard (required for kind hazardous) and frame (id or name of a coordinate system, ship frames or "map": the shape is given in that frame and converted once to world; a box in a rotated frame becomes a prism; alignment frames, also as the active frame, are refused (SPC_FRAME_UNSUPPORTED); "world" forces world). ' +
    'Without `frame` the box / prism is read in the ACTIVE coordinate system (set_active_coordinate_system) when one is set, else world. ' +
    RELATIVE_ENTRY_HINT +
    ' (box corners and prism vertices; previous = the vertex before). ' +
    'Query members with space_contents, check with check_spaces / check_hazardous_areas. Mm documents only. Returns data.space { id, name, kind, centre, min, max } (world extent).',
  params: z.object({
    name: z.string().min(1).describe('Unique space name, e.g. "AREA-200".'),
    kind: z
      .enum(SPACE_KINDS)
      .describe(
        'area / zone / drawing_volume: grouping; keep_out, maintenance, operation, lifting: must stay free; escape: route that must stay clear; hazardous: classified area.',
      ),
    box: z
      .object({
        min: z
          .union([vec3('Minimum corner [x, y, z], mm.'), relativePointSchema])
          .describe('Minimum corner [x, y, z] mm, or a relative point.'),
        max: z
          .union([vec3('Maximum corner [x, y, z], mm.'), relativePointSchema])
          .describe('Maximum corner [x, y, z] mm, or a relative point.'),
      })
      .describe('Axis-aligned box (give box or prism).')
      .optional(),
    prism: z
      .object({
        polygon: z
          .array(z.union([vec2('Vertex [x, y], mm.'), relativePointSchema]))
          .min(3)
          .max(MAX_PATH_POINTS)
          .describe('Plan polygon, 3+ vertices, not self-crossing.'),
        zMin: z.number().describe('Bottom of the prism, mm.'),
        zMax: z.number().describe('Top of the prism, mm (> zMin).'),
      })
      .describe('Extruded polygon (give box or prism).')
      .optional(),
    parentId: z.string().describe('Id or name of the parent space (hierarchy).').optional(),
    hazard: hazardParam.optional(),
    frame: z
      .string()
      .describe('Id or name of a frame the box / prism is given in (default: the active system, else world; "world" forces world).')
      .optional(),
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
          ? 'a hazardous space needs hazard { zone, ... } (gas zone 0 / 1 / 2: gasGroup, tClass; dust zone 20 / 21 / 22: dustGroup, maxSurfaceTempC)'
          : `hazard is only for kind hazardous, not ${kind}`,
        [],
        ['hazard'],
      );
    const stored = hazard === undefined ? undefined : hazardOf(hazard);
    if (typeof stored === 'string') return fail('SPC_HAZARD_MISSING', stored, [], ['hazard']);
    const parent = parentId === undefined ? undefined : findSpace(slice, parentId);
    if (parentId !== undefined && parent === undefined)
      return fail('SPC_PARENT_UNKNOWN', `no space "${parentId}"`, [parentId], ['parentId']);
    const input = inputFrame(doc, frameRef);
    if ('error' in input) return fail('SPC_FRAME_UNKNOWN', input.error, frameRef === undefined ? [] : [frameRef], ['frame']);
    const corners = box === undefined ? undefined : resolvePointList(doc, frameRef, [box.min, box.max]);
    if (corners !== undefined && 'error' in corners) return fail('SPC_RELATIVE_INVALID', corners.error, [], ['box']);
    const vertices = prism === undefined ? undefined : resolvePointList(doc, frameRef, prism.polygon, 2);
    if (vertices !== undefined && 'error' in vertices) return fail('SPC_RELATIVE_INVALID', vertices.error, [], ['prism.polygon']);
    const typedBox =
      corners === undefined ? undefined : { min: corners.points[0] as unknown as Vec3, max: corners.points[1] as unknown as Vec3 };
    const typedPrism =
      prism === undefined || vertices === undefined ? undefined : { ...prism, polygon: vertices.points as unknown as Vec2[] };
    if (input.frame !== null && !input.frame.affine)
      return fail(
        'SPC_FRAME_UNSUPPORTED',
        `${input.source === 'active' ? 'the active frame' : 'frame'} ${input.frame.name} is an alignment frame: a box / prism cannot be given in station / offset coordinates; pass frame "world" or a coordinate system, ship frames or "map"${input.source === 'active' ? ' (or clear the active frame)' : ''}`,
        [],
        input.source === 'active' ? [] : ['frame'],
      );
    const shape = worldShape(typedBox, typedPrism, input.frame);
    if (typeof shape === 'string') return fail('SPC_EMPTY_VOLUME', shape, [], [box === undefined ? 'prism' : 'box']);
    const space: Space = {
      id: nextId('space'),
      name,
      kind,
      shape,
      ...(parent === undefined ? {} : { parentId: parent.id }),
      ...(stored === undefined ? {} : { hazard: stored }),
    };
    const volume = volumeOf(doc, space) as Volume;
    const extent = 'box' in shape ? shape.box : undefined;
    return {
      document: withSpaces(doc, { ...slice, spaces: { ...slice.spaces, [space.id]: space }, spaceOrder: [...slice.spaceOrder, space.id] }),
      summary: `Defined ${kind} space ${name} (${space.id})${parent === undefined ? '' : ` in ${parent.name}`}${extent === undefined ? ' as a prism' : `: [${extent.min.join(', ')}] .. [${extent.max.join(', ')}] mm`}${frameNote(input)}.`,
      affected: [space.id],
      data: { space: spaceSummary(space, volume) },
    };
  },
});

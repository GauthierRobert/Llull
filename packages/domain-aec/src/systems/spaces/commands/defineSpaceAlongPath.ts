/** `define_space_along_path` (FR-S3P-22): a corridor space swept along a plan polyline (escape route, pipe-rack corridor). */

import { defineCommand, vec2, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec2 } from '@core/model/vectors';
import { frameNote, inputFrame } from '../../coordinates/inputFrame';
import { RELATIVE_ENTRY_HINT, relativePointSchema, resolvePointList } from '../../coordinates/relativeEntry';
import { refuseSpaces } from '../codes';
import { MAX_PATH_POINTS, SPACE_KINDS, type Hazard } from '../model';
import { hazardParam } from './defineSpace';
import { addSpace } from './newSpace';

const MIN_SEGMENT_MM = 1e-6;

/**
 * @affects systems.spaces.spaces[new id]
 * @invariant the stored shape is `path { polyline, width, zMin, zMax }` in world mm: one rectangle of `width` per segment, each extended by half the width at both ends so bends leave no gap; membership and checks test every rectangle exactly (no bounding box)
 * @failure non-mm document -> SPC_UNITS_UNSUPPORTED; fewer than 2 points, a repeated point, width <= 0 or zMax <= zMin -> SPC_EMPTY_VOLUME; unknown frame -> SPC_FRAME_UNKNOWN; alignment frame -> SPC_FRAME_UNSUPPORTED; duplicate name -> SPC_NAME_DUPLICATE; hazardous without hazard -> SPC_HAZARD_MISSING; unknown parent -> SPC_PARENT_UNKNOWN
 */
export const defineSpaceAlongPath = defineCommand({
  name: 'define_space_along_path',
  description:
    'Define a corridor space along a plan polyline: a swept box of the given width and height between zMin and zMax (mm), e.g. an escape route or a pipe-rack corridor. ' +
    'Each segment is a rectangle of that width, extended by half the width at both ends so bends are gap-free. Kinds, parent, hazard and frame as define_space ' +
    RELATIVE_ENTRY_HINT +
    ' (path points; previous = the point before). ' +
    '(points are read in the ACTIVE coordinate system when no frame is given; alignment frames are refused). space_contents and check_spaces test the corridor exactly (point containment, overlap, inside), not by its bounding box. Mm documents only. ' +
    'Returns data.space { id, name, kind, centre, min, max } (world extent of the corridor).',
  params: z.object({
    name: z.string().min(1).describe('Unique space name, e.g. "ESC-1".'),
    kind: z.enum(SPACE_KINDS).describe('Space kind (see define_space): escape / keep_out / maintenance stay free of other objects.'),
    polyline: z
      .array(z.union([vec2('Path point [x, y], mm.'), relativePointSchema]).describe('Path point [x, y] mm, or a relative point.'))
      .min(2)
      .max(MAX_PATH_POINTS)
      .describe('Centre line in plan, 2+ points, consecutive points distinct.'),
    width: z.number().positive().max(1e7).describe('Corridor width in mm, centred on the polyline.'),
    zMin: z.number().describe('Bottom of the corridor, mm.'),
    zMax: z.number().describe('Top of the corridor, mm (> zMin).'),
    parentId: z.string().describe('Id or name of the parent space.').optional(),
    hazard: hazardParam.optional(),
    frame: z
      .string()
      .describe('Id or name of a frame the polyline is given in (default: the active system, else world; "world" forces world).')
      .optional(),
  }),
  run: (doc, { name, kind, polyline, width, zMin, zMax, parentId, hazard, frame: frameRef }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseSpaces(doc, 'define_space_along_path', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('SPC_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const input = inputFrame(doc, frameRef);
    if ('error' in input) return fail('SPC_FRAME_UNKNOWN', input.error, frameRef === undefined ? [] : [frameRef], ['frame']);
    if (input.frame !== null && !input.frame.affine)
      return fail(
        'SPC_FRAME_UNSUPPORTED',
        `frame ${input.frame.name} is an alignment frame: give the polyline in a coordinate system or world`,
        [],
        ['frame'],
      );
    const typed = resolvePointList(doc, frameRef, polyline, 2);
    if ('error' in typed) return fail('SPC_RELATIVE_INVALID', typed.error, [], ['polyline']);
    const world: Vec2[] = (typed.points as unknown as Vec2[]).map((point) => {
      const lifted = input.frame === null ? null : input.frame.toWorld([point[0], point[1], 0]);
      return lifted === null || lifted === undefined ? point : [lifted[0], lifted[1]];
    });
    const lift = (z0: number): number => input.frame?.toWorld([0, 0, z0])?.[2] ?? z0;
    const [zA, zB] = [lift(zMin), lift(zMax)];
    const repeated = world.some((point, index) => {
      const before = world[index - 1];
      return before !== undefined && Math.hypot(point[0] - before[0], point[1] - before[1]) < MIN_SEGMENT_MM;
    });
    if (repeated) return fail('SPC_EMPTY_VOLUME', 'two consecutive polyline points coincide', [], ['polyline']);
    if (zMax - zMin <= 0) return fail('SPC_EMPTY_VOLUME', 'zMax must be above zMin', [], ['zMax']);
    return addSpace(doc, {
      command: 'define_space_along_path',
      name,
      kind,
      parentId,
      hazard: hazard as Hazard | undefined,
      shape: { path: { polyline: world, width, zMin: Math.min(zA, zB), zMax: Math.max(zA, zB) } },
      origin: `along a ${world.length}-point path, width ${width} mm${frameNote(input)}`,
    });
  },
});

/** `coordinates_in_frame` (FR-S3P-25, TR-SVC-13): convert world points or object positions to / from any frame (system, ship, alignment, map). */

import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { refuseCoordinates } from '../codes';
import type { ResolvedFrame } from '../frames';
import { inputFrame } from '../inputFrame';
import { placementOf } from '../placement';

type Row = Record<string, unknown>;

const framePointParam = z.object({
  frame: z.union([z.string(), z.number()]).describe('Frame label ("Fr50") or frame number.'),
  offsetMm: z.number().describe('Distance from the frame toward the bow, mm (default 0).').optional(),
  y: z.number().describe('Ship y, mm (default 0).').optional(),
  z: z.number().describe('Ship z, mm (default 0).').optional(),
});

/** Frame coordinates of the frame -> world inputs, or why they are invalid. */
function frameInputs(
  frame: ResolvedFrame,
  points: readonly Vec3[],
  stationOffset: readonly (readonly number[])[],
  frameOffsets: readonly z.infer<typeof framePointParam>[],
): Vec3[] | string {
  if (stationOffset.length > 0 && frame.kind !== 'alignment')
    return `stationOffset is for alignment frames; ${frame.name} is a ${frame.kind} frame`;
  if (frameOffsets.length > 0 && frame.kind !== 'ship') return `frameOffsets is for ship frames; ${frame.name} is a ${frame.kind} frame`;
  const inputs: Vec3[] = [...points];
  for (const entry of stationOffset) {
    if (!entry.every(Number.isFinite)) return 'stationOffset entries are [station, offset, z?] numbers';
    inputs.push([entry[0] as number, entry[1] as number, entry[2] ?? 0]);
  }
  for (const entry of frameOffsets) {
    const x = frame.frameToCoordinate?.(entry.frame) ?? null;
    if (x === null) return `"${entry.frame}" is not a frame of ${frame.name}`;
    inputs.push([x + (entry.offsetMm ?? 0), entry.y ?? 0, entry.z ?? 0]);
  }
  return inputs;
}

interface Inputs {
  readonly points: readonly unknown[] | undefined;
  readonly objectIds: readonly unknown[] | undefined;
  readonly stationOffset: readonly unknown[] | undefined;
  readonly frameOffsets: readonly unknown[] | undefined;
}

/** Why the input mix is invalid, or null. */
function inputProblem(inputs: Inputs, toWorldFlag: boolean, inverse: boolean): string | null {
  const count = (list: readonly unknown[] | undefined): number => (list ?? []).length;
  if (count(inputs.stationOffset) + count(inputs.frameOffsets) > 0 && count(inputs.points) > 0 && !toWorldFlag)
    return 'stationOffset / frameOffsets convert frame -> world, points are world mm: give points with toWorld true (frame coordinates) or in a separate call';
  if (count(inputs.points) + count(inputs.objectIds) + count(inputs.stationOffset) + count(inputs.frameOffsets) === 0)
    return 'give points, objectIds, stationOffset or frameOffsets';
  if (inverse && count(inputs.objectIds) > 0) return 'objectIds are world positions: they cannot be combined with toWorld';
  return null;
}

/**
 * @invariant pure query; world -> frame and frame -> world are inverse (round trip <= 1e-9 mm; map metres); an object's position is its placement point (equipment: plan location at the level elevation); the frame is `frame`, else `system`, else the active one (set_active_coordinate_system); stationOffset / frameOffsets imply frame -> world
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; unknown system -> CRD_SYSTEM_UNKNOWN; unknown frame, or none named and none active -> CRD_FRAME_UNKNOWN; no input, objectIds with toWorld, frame and system naming two frames, an input kind the frame does not take, stationOffset / frameOffsets mixed with points without toWorld -> CRD_INPUT_INVALID; unknown object -> CRD_OBJECT_UNKNOWN; a point with no position in the frame (before the start of an alignment) -> a row with null fields, counted in the summary
 */
export const coordinatesInFrame = defineCommand({
  name: 'coordinates_in_frame',
  description:
    'Convert positions between the world frame (mm) and a frame: a coordinate system (define_coordinate_system), ship frames (define_ship_frames), an alignment (define_alignment_frame) or "map" (define_map_conversion / site CRS). ' +
    'Name it with `frame` (id or name; `system` is the older alias; neither = the active frame of set_active_coordinate_system). Default (toWorld false): world -> frame for `points` [[x, y, z], ...] mm and / or `objectIds` (equipment tags or building element ids: ' +
    'their placement point). With toWorld true: frame -> world for `points` in the frame coordinates (local x, y, z; ship x, y, z mm; alignment station, offset, z mm; map E, N, H metres). Shortcuts that imply frame -> world: ' +
    '`stationOffset` [[station, offset, z?]] (alignment frames) and `frameOffsets` [{ frame: "Fr50", offsetMm, y, z }] (ship frames); they cannot be mixed with `points` unless toWorld is true. ' +
    'data.points = [{ input, local | world, ...per frame }]: local systems add labelled { E, N, EL }; ship frames add frame ("Fr50"), frameNumber, offsetMm (from the nearest frame); alignments add station, offset (+ right), elevation (null fields before the start); ' +
    'map adds map [E, N, H]. data.frame { id, name, kind }.',
  annotations: { readOnly: true },
  params: z.object({
    frame: z
      .string()
      .min(1)
      .describe('Id or name of the frame: a system, ship frames, an alignment frame, or "map". Default: `system`, else the active frame.')
      .optional(),
    system: z.string().min(1).describe('Id or name of a coordinate system (older alias of `frame`).').optional(),
    points: z
      .array(vec3('Point [x, y, z].'))
      .max(10000)
      .describe('Points to convert: world mm (default), or frame coordinates with toWorld.')
      .optional(),
    objectIds: z
      .array(z.string())
      .max(10000)
      .describe('Equipment tags / building element ids whose placement point is converted (world -> frame only).')
      .optional(),
    toWorld: z.boolean().describe('false (default): world -> frame; true: frame -> world.').optional(),
    stationOffset: z
      .array(z.array(z.number()).min(2).max(3))
      .max(10000)
      .describe('Alignment frames: [[station, offset, z?], ...] mm, offset positive right; converted to world.')
      .optional(),
    frameOffsets: z
      .array(framePointParam)
      .max(10000)
      .describe('Ship frames: [{ frame: "Fr50", offsetMm, y, z }, ...]; converted to world.')
      .optional(),
  }),
  run: (doc, { frame: frameRef, system, points, objectIds, toWorld: toWorldFlag, stationOffset, frameOffsets }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'coordinates_in_frame', code, message, ids);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    if (frameRef !== undefined && system !== undefined && frameRef !== system)
      return fail('CRD_INPUT_INVALID', 'frame and system name two frames: give one');
    const named = frameRef ?? system;
    const resolved = inputFrame(doc, named);
    if ('error' in resolved)
      return fail(
        system !== undefined && frameRef === undefined ? 'CRD_SYSTEM_UNKNOWN' : 'CRD_FRAME_UNKNOWN',
        resolved.error,
        named === undefined ? [] : [named],
      );
    const { frame } = resolved;
    if (frame === null) return fail('CRD_FRAME_UNKNOWN', 'name a frame (frame), or set one with set_active_coordinate_system');
    const direct = (stationOffset ?? []).length + (frameOffsets ?? []).length > 0;
    const inverse = toWorldFlag === true || direct;
    const problem = inputProblem({ points, objectIds, stationOffset, frameOffsets }, toWorldFlag === true, inverse);
    if (problem !== null) return fail('CRD_INPUT_INVALID', problem);
    const rows: Row[] = [];
    let missing = 0;
    if (inverse) {
      const inputs = frameInputs(frame, points ?? [], stationOffset ?? [], frameOffsets ?? []);
      if (typeof inputs === 'string') return fail('CRD_INPUT_INVALID', inputs);
      for (const input of inputs) {
        const world = frame.toWorld(input);
        if (world === null) missing += 1;
        rows.push({ input, world, ...frame.describe(input) });
      }
    } else {
      const convert = (input: Vec3, extra: Row): void => {
        const local = frame.fromWorld(input);
        if (local === null) missing += 1;
        rows.push({ input, ...extra, local, ...frame.describe(local) });
      };
      for (const point of points ?? []) convert(point, {});
      for (const reference of objectIds ?? []) {
        const placement = placementOf(doc, reference);
        if (placement === null) return fail('CRD_OBJECT_UNKNOWN', `no placed equipment or element "${reference}"`, [reference]);
        convert(placement.point, { id: placement.id, tag: placement.tag });
      }
    }
    return {
      document: doc,
      summary:
        `Converted ${rows.length} position(s) ${inverse ? 'to world from' : 'to'} ${frame.name}` +
        `${resolved.source === 'active' ? ' (the active system)' : ''}${missing === 0 ? '' : `; ${missing} without a position in the frame (null)`}.`,
      affected: [],
      data: { system: { id: frame.id, name: frame.name }, frame: { id: frame.id, name: frame.name, kind: frame.kind }, points: rows },
    };
  },
});

/** `coordinates_in_frame` (FR-S3P-25): convert world points or object positions to / from a local coordinate system. */

import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { refuseCoordinates } from '../codes';
import { labelled, toLocal, toWorld } from '../frame';
import { findNamed, getCoordinates } from '../model';
import { placementOf } from '../placement';

/**
 * @invariant pure query; world -> local = R(-theta)(p - origin), local -> world its inverse (round trip <= 1e-9 mm); an object's position is its placement point (equipment: plan location at the level elevation)
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; unknown system -> CRD_SYSTEM_UNKNOWN; no input, or objectIds with toWorld -> CRD_INPUT_INVALID; unknown object -> CRD_OBJECT_UNKNOWN
 */
export const coordinatesInFrame = defineCommand({
  name: 'coordinates_in_frame',
  description:
    'Convert positions between the world frame and a named local coordinate system (define_coordinate_system). Default (toWorld false): world -> local, for `points` [[x, y, z], ...] (mm) ' +
    'and / or `objectIds` (equipment tags or building element ids: their placement point, the plan location at the level elevation). With toWorld true: local -> world for `points` only. ' +
    'data.points = [{ input, id?, tag?, local | world, labelled: { E, N, EL } }] (labelled = the local coordinates under the axis names of the system).',
  annotations: { readOnly: true },
  params: z.object({
    system: z.string().min(1).describe('Id or name of the coordinate system.'),
    points: z
      .array(vec3('Point [x, y, z], mm.'))
      .max(10000)
      .describe('Points to convert, mm (world coordinates, or local ones with toWorld).')
      .optional(),
    objectIds: z
      .array(z.string())
      .max(10000)
      .describe('Equipment tags / building element ids whose placement point is converted (world -> local only).')
      .optional(),
    toWorld: z.boolean().describe('false (default): world -> local; true: local -> world.').optional(),
  }),
  run: (doc, { system, points, objectIds, toWorld: toWorldFlag }): CommandResult => {
    const inverse = toWorldFlag === true;
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'coordinates_in_frame', code, message, ids);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    const frame = findNamed(coordinates.systems, coordinates.systemOrder, system);
    if (frame === undefined) return fail('CRD_SYSTEM_UNKNOWN', `no coordinate system "${system}"`, [system]);
    if ((points ?? []).length + (objectIds ?? []).length === 0) return fail('CRD_INPUT_INVALID', 'give points and / or objectIds');
    if (inverse && (objectIds ?? []).length > 0)
      return fail('CRD_INPUT_INVALID', 'objectIds are world positions: they cannot be combined with toWorld');
    const rows: Array<Record<string, unknown>> = [];
    for (const point of points ?? []) {
      const converted: Vec3 = inverse ? toWorld(frame, point) : toLocal(frame, point);
      const local = inverse ? point : converted;
      rows.push({ input: point, [inverse ? 'world' : 'local']: converted, labelled: labelled(frame, local) });
    }
    for (const reference of objectIds ?? []) {
      const placement = placementOf(doc, reference);
      if (placement === null) return fail('CRD_OBJECT_UNKNOWN', `no placed equipment or element "${reference}"`, [reference]);
      const local = toLocal(frame, placement.point);
      rows.push({ input: placement.point, id: placement.id, tag: placement.tag, local, labelled: labelled(frame, local) });
    }
    return {
      document: doc,
      summary: `Converted ${rows.length} position(s) ${inverse ? 'to world from' : 'to'} ${frame.name}.`,
      affected: [],
      data: { system: { id: frame.id, name: frame.name }, points: rows },
    };
  },
});

/** `define_coordinate_system` (TR-S3P-09): a named local frame (origin + rotation about Z + axis labels). */

import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { refuseCoordinates } from '../codes';
import { frameNameTaken } from '../frames';
import { DEFAULT_AXIS_NAMES, getCoordinates, withCoordinates, type CoordinateSystem } from '../model';

/**
 * @affects systems.coordinates.systems[new id]
 * @invariant a frame never moves model geometry: it only converts positions at the command boundary; local = R(-theta)(p - origin) about +Z, mm
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; name of another frame (any kind) or "map" -> CRD_NAME_DUPLICATE
 */
export const defineCoordinateSystem = defineCommand({
  name: 'define_coordinate_system',
  description:
    'Define a named local plant coordinate system: origin [x, y, z] in world mm, rotationDegCcw (counter-clockwise rotation of its X axis about +Z, degrees) and optional axisNames ' +
    '(default ["E", "N", "EL"]: labels of the local X, Y, Z used when positions are reported). Convert positions with coordinates_in_frame; place on a radial grid with grid_point. ' +
    'Mm documents only. Returns data.system { id, name, origin, rotationDegCcw, axisNames }.',
  params: z.object({
    name: z.string().min(1).describe('Unique system name (unique among all frames; "map" and "world" are reserved), e.g. "PLANT-NORTH".'),
    origin: vec3('Origin of the system in world coordinates, mm [x, y, z].'),
    rotationDegCcw: z
      .number()
      .describe('Rotation of the local X axis about +Z, degrees counter-clockwise from world +X (default 0 = aligned).')
      .optional(),
    axisNames: z
      .tuple([z.string().min(1), z.string().min(1), z.string().min(1)])
      .describe('Labels of the local X, Y and Z axes, default ["E", "N", "EL"].')
      .optional(),
  }),
  run: (doc, { name, origin, rotationDegCcw, axisNames }): CommandResult => {
    if (doc.units !== 'mm')
      return refuseCoordinates(doc, 'define_coordinate_system', 'CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    if (frameNameTaken(coordinates, name))
      return refuseCoordinates(
        doc,
        'define_coordinate_system',
        'CRD_NAME_DUPLICATE',
        `a frame "${name}" exists (or the name is reserved)`,
        [],
        ['name'],
      );
    const rotation = rotationDegCcw === undefined ? 0 : rotationDegCcw;
    const system: CoordinateSystem = {
      id: nextId('crs'),
      name,
      origin,
      rotationDegCcw: rotation,
      axisNames: axisNames ?? DEFAULT_AXIS_NAMES,
    };
    return {
      document: withCoordinates(doc, {
        ...coordinates,
        systems: { ...coordinates.systems, [system.id]: system },
        systemOrder: [...coordinates.systemOrder, system.id],
      }),
      summary: `Defined coordinate system ${name} (${system.id}): origin [${origin.join(', ')}] mm, rotation ${rotation} deg ccw, axes ${system.axisNames.join('/')}.`,
      affected: [system.id],
      data: { system },
    };
  },
});

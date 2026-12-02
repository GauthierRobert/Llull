/** `define_ship_frames` (TR-SVC-13, FR-SVC-17): a ship frame table (frame spacing, aft perpendicular origin, axis directions). */

import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { refuseCoordinates } from '../codes';
import { frameNameTaken } from '../frames';
import { getCoordinates, withCoordinates, type ShipFrames, type ShipSpacing } from '../model';
import { framePosition } from '../shipFrames';

/** The spacing rows of the params, or why they are invalid. */
function spacingRows(spacingMm: number | undefined, table: readonly ShipSpacing[] | undefined): readonly ShipSpacing[] | string {
  if ((spacingMm === undefined) === (table === undefined)) return 'give exactly one of spacingMm and spacingTable';
  if (spacingMm !== undefined) return spacingMm > 0 ? [{ fromFrame: 0, spacingMm }] : 'spacingMm must be > 0';
  const rows = table ?? [];
  if (rows.length === 0 || rows[0]?.fromFrame !== 0) return 'spacingTable must start at fromFrame 0';
  if (rows.some((row, index) => !(row.spacingMm > 0) || (index > 0 && row.fromFrame <= (rows[index - 1]?.fromFrame ?? 0))))
    return 'spacingTable rows need spacingMm > 0 and increasing fromFrame';
  return rows;
}

/**
 * @affects systems.coordinates.ships[new id]
 * @invariant frame n sits at ship x = sum of the spacings below n (mm from the aft perpendicular); world = origin + Rz(rotation) (sx x, sy y, sz z) with the signs of `axes`; a frame never moves model geometry; round trip <= 1e-9 mm
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; empty or taken name (any frame kind, or "map") -> CRD_NAME_DUPLICATE; both / neither of spacingMm and spacingTable, bad rows -> CRD_FRAME_INVALID
 */
export const defineShipFrames = defineCommand({
  name: 'define_ship_frames',
  description:
    'Define ship frames (a frame table): frame n sits at longitudinal position x(n) mm from the aft perpendicular, uniformly spacingMm apart or by spacingTable [{ fromFrame, spacingMm }] ' +
    '(first row fromFrame 0, increasing; each spacing applies from its frame on; frames aft of 0 use the first spacing). `origin` is the aft perpendicular in world mm [x, y, z] (default the world origin; "aft_perpendicular" = the same). ' +
    'axes give the directions of the ship coordinates: x "forward" (default, ship x grows toward world +X) or "aft", y "port" (default, world +Y when forward) or "starboard", z "up" (default) or "down"; rotationDegCcw turns the ship about +Z. ' +
    'Frames are named `${prefix}${number}` (default prefix "Fr": "Fr50"). coordinates_in_frame frame <name> reports world points as frame + offset (positive toward the bow) and y, z; with toWorld, points are ship [x, y, z] mm, ' +
    'frameOffsets [{ frame: "Fr50", offsetMm, y, z }] give a frame label plus offset. Mm documents only. Returns data.ship { id, name, origin, axes, spacing, prefix, rotationDegCcw }.',
  params: z.object({
    name: z.string().min(1).describe('Unique frame-table name (unique among all frames), e.g. "HULL". "map" and "world" are reserved.'),
    spacingMm: z.number().describe('Uniform frame spacing, mm (give spacingMm or spacingTable).').optional(),
    spacingTable: z
      .array(
        z.object({
          fromFrame: z.number().describe('First frame number the spacing applies to (first row 0).'),
          spacingMm: z.number().describe('Spacing between frames from `fromFrame` on, mm (> 0).'),
        }),
      )
      .max(1000)
      .describe('Variable frame spacing, rows with increasing fromFrame, the first at 0 (give spacingMm or spacingTable).')
      .optional(),
    origin: z
      .union([vec3('Aft perpendicular in world coordinates, mm [x, y, z].'), z.literal('aft_perpendicular')])
      .describe('Aft perpendicular: a world point [x, y, z] mm, or "aft_perpendicular" for the world origin (default).')
      .optional(),
    axes: z
      .object({
        x: z.enum(['forward', 'aft']).describe('Direction ship x grows toward (default forward).').optional(),
        y: z.enum(['port', 'starboard']).describe('Direction ship y grows toward (default port).').optional(),
        z: z.enum(['up', 'down']).describe('Direction ship z grows toward (default up).').optional(),
      })
      .describe('Directions of the ship axes (defaults forward / port / up).')
      .optional(),
    rotationDegCcw: z
      .number()
      .describe('Rotation of the ship x axis about +Z from world +X, degrees counter-clockwise (default 0).')
      .optional(),
    prefix: z.string().describe('Frame label prefix (default "Fr").').optional(),
  }),
  run: (doc, { name, spacingMm, spacingTable, origin, axes, rotationDegCcw, prefix }): CommandResult => {
    const fail = (code: string, message: string, paths: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'define_ship_frames', code, message, [], paths);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    if (frameNameTaken(coordinates, name))
      return fail('CRD_NAME_DUPLICATE', `a frame named "${name}" exists (or the name is reserved)`, ['name']);
    const spacing = spacingRows(spacingMm, spacingTable);
    if (typeof spacing === 'string') return fail('CRD_FRAME_INVALID', spacing, ['spacingMm', 'spacingTable']);
    const ship: ShipFrames = {
      id: nextId('ship'),
      name,
      origin: origin === undefined || origin === 'aft_perpendicular' ? [0, 0, 0] : origin,
      rotationDegCcw: rotationDegCcw ?? 0,
      axes: { x: axes?.x ?? 'forward', y: axes?.y ?? 'port', z: axes?.z ?? 'up' },
      spacing,
      prefix: prefix ?? 'Fr',
    };
    return {
      document: withCoordinates(doc, {
        ...coordinates,
        ships: { ...coordinates.ships, [ship.id]: ship },
        shipOrder: [...(coordinates.shipOrder ?? []), ship.id],
      }),
      summary: `Defined ship frames ${name} (${ship.id}): ${ship.prefix}1 at ${framePosition(spacing, 1)} mm, axes ${ship.axes.x}/${ship.axes.y}/${ship.axes.z}, origin [${ship.origin.join(', ')}] mm.`,
      affected: [ship.id],
      data: { ship },
    };
  },
});

/** `add_elevation_plane` and `add_radial_grid` (FR-S3P-26): named horizontal planes and radial grids next to the rectangular grid. */

import { defineCommand, vec2, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec2 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { refuseCoordinates } from '../codes';
import { systemInput } from '../inputFrame';
import { RELATIVE_ENTRY_HINT, relativePointSchema, resolvePoint } from '../relativeEntry';
import { MAX_RADIAL_LINES, getCoordinates, withCoordinates, type ElevationPlane, type RadialGrid } from '../model';

const systemParam = z
  .string()
  .min(1)
  .describe(
    'Id or name of a coordinate system the values are given in (default: the active system when it is a coordinate system, else the world frame; "world" forces the world frame; with an active ship / alignment / map frame and no system the command is refused, CRD_ACTIVE_UNSUPPORTED).',
  )
  .optional();

const activeBlocked = (frame: string): string =>
  `the active frame is ${frame}: elevation planes and radial grids are stored in a coordinate system; pass system (a coordinate system id / name) or "world"`;

const distinct = (values: readonly (number | string)[]): boolean => new Set(values).size === values.length;

/**
 * @affects systems.coordinates.planes[new id]
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; duplicate name -> CRD_NAME_DUPLICATE; unknown system -> CRD_SYSTEM_UNKNOWN; an active ship / alignment / map frame without system -> CRD_ACTIVE_UNSUPPORTED
 */
export const addElevationPlane = defineCommand({
  name: 'add_elevation_plane',
  description:
    'Add a named elevation plane (a horizontal reference level such as "TOS-PIPERACK") at elevationMm. With `system` the elevation is measured from the origin height of that coordinate system, ' +
    'otherwise it is a world elevation. grid_point can place a point on the plane. Mm documents only. Returns data.plane { id, name, elevationMm, worldElevationMm }.',
  params: z.object({
    name: z.string().min(1).describe('Unique plane name.'),
    elevationMm: z.number().describe('Elevation in mm (world, or above the origin height of `system`).'),
    system: systemParam,
  }),
  run: (doc, { name, elevationMm, system }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'add_elevation_plane', code, message, ids);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    if (Object.values(coordinates.planes).some((plane) => plane.name === name))
      return fail('CRD_NAME_DUPLICATE', `an elevation plane "${name}" exists`);
    const { system: frame, viaActive, unknown, blockedBy } = systemInput(coordinates, system);
    if (blockedBy !== undefined) return fail('CRD_ACTIVE_UNSUPPORTED', activeBlocked(blockedBy));
    if (unknown) return fail('CRD_SYSTEM_UNKNOWN', `no coordinate system "${system}"`, [system as string]);
    const plane: ElevationPlane = { id: nextId('plane'), name, elevationMm, ...(frame === undefined ? {} : { system: frame.id }) };
    return {
      document: withCoordinates(doc, {
        ...coordinates,
        planes: { ...coordinates.planes, [plane.id]: plane },
        planeOrder: [...coordinates.planeOrder, plane.id],
      }),
      summary: `Added elevation plane ${name} (${plane.id}) at ${elevationMm} mm${frame === undefined ? '' : ` in ${frame.name}${viaActive ? ' (the active system)' : ''}`}.`,
      affected: [plane.id],
      data: { plane: { ...plane, worldElevationMm: elevationMm + (frame?.origin[2] ?? 0) } },
    };
  },
});

/**
 * @affects systems.coordinates.grids[new id]
 * @invariant angles are counter-clockwise from the +X axis of `system` (world when absent); labels, when given, are one per angle
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; duplicate name -> CRD_NAME_DUPLICATE; unknown system -> CRD_SYSTEM_UNKNOWN; an active ship / alignment / map frame without system -> CRD_ACTIVE_UNSUPPORTED; empty / duplicate angles or radii, radius <= 0, label count mismatch -> CRD_GRID_INVALID
 */
export const addRadialGrid = defineCommand({
  name: 'add_radial_grid',
  description:
    'Add a named radial grid: a centre [x, y] (mm), grid lines at anglesDeg (degrees counter-clockwise from the +X axis of `system`, world when omitted), concentric circles at radiiMm (> 0), ' +
    'optional labels (one per angle, e.g. ["A", "B"]). grid_point returns the world point at the intersection of a line and a circle. Mm documents only. Returns data.grid { id, name, ... }.',
  params: z.object({
    name: z.string().min(1).describe('Unique grid name.'),
    centre: z
      .union([vec2('Grid centre [x, y], mm (in `system` when given, else world).'), relativePointSchema])
      .describe(`Grid centre [x, y], mm (in \`system\` when given, else world). ${RELATIVE_ENTRY_HINT}`),
    anglesDeg: z
      .array(z.number())
      .max(MAX_RADIAL_LINES)
      .describe('Angles of the radial lines, degrees counter-clockwise from +X (distinct modulo 360).'),
    radiiMm: z.array(z.number()).max(MAX_RADIAL_LINES).describe('Radii of the concentric circles, mm (> 0, distinct).'),
    labels: z
      .array(z.string().min(1))
      .max(MAX_RADIAL_LINES)
      .describe('One label per angle, in the same order (e.g. "A", "B"; distinct).')
      .optional(),
    system: systemParam,
  }),
  run: (doc, { name, centre: centreInput, anglesDeg, radiiMm, labels, system }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'add_radial_grid', code, message, ids);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    if (Object.values(coordinates.grids).some((grid) => grid.name === name))
      return fail('CRD_NAME_DUPLICATE', `a radial grid "${name}" exists`);
    const { system: frame, viaActive, unknown, blockedBy } = systemInput(coordinates, system);
    if (blockedBy !== undefined) return fail('CRD_ACTIVE_UNSUPPORTED', activeBlocked(blockedBy));
    if (unknown) return fail('CRD_SYSTEM_UNKNOWN', `no coordinate system "${system}"`, [system as string]);
    const given = resolvePoint(doc, system, centreInput, 2);
    if ('error' in given) return fail('CRD_RELATIVE_INVALID', given.error);
    const centre = given.point as unknown as Vec2;
    const normalised = anglesDeg.map((angle) => Math.round((((angle % 360) + 360) % 360) * 1e9) / 1e9);
    const problem =
      anglesDeg.length === 0 || radiiMm.length === 0
        ? 'give at least one angle and one radius'
        : radiiMm.some((radius) => radius <= 0)
          ? 'radii must be > 0'
          : !distinct(normalised) || !distinct(radiiMm)
            ? 'angles (modulo 360) and radii must be distinct'
            : labels !== undefined && (labels.length !== anglesDeg.length || !distinct(labels))
              ? 'labels must be distinct and one per angle'
              : undefined;
    if (problem !== undefined) return fail('CRD_GRID_INVALID', problem);
    const grid: RadialGrid = {
      id: nextId('rgrid'),
      name,
      centre,
      anglesDeg,
      radiiMm,
      ...(labels === undefined ? {} : { labels }),
      ...(frame === undefined ? {} : { system: frame.id }),
    };
    return {
      document: withCoordinates(doc, {
        ...coordinates,
        grids: { ...coordinates.grids, [grid.id]: grid },
        gridOrder: [...coordinates.gridOrder, grid.id],
      }),
      summary: `Added radial grid ${name} (${grid.id}): ${anglesDeg.length} line(s), ${radiiMm.length} circle(s) around [${centre.join(', ')}] mm${viaActive ? ` in ${frame?.name} (the active system)` : ''}.`,
      affected: [grid.id],
      data: { grid },
    };
  },
});

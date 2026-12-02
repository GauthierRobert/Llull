/** `grid_point` (FR-S3P-26): the world point at a radial grid intersection, optionally on an elevation plane. */

import { own } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { refuseCoordinates } from '../codes';
import { toWorld } from '../frame';
import { findNamed, getCoordinates, type CoordinatesSlice, type RadialGrid } from '../model';

const ANGLE_TOLERANCE_DEG = 1e-6;
const RADIUS_TOLERANCE_MM = 1e-6;

const wrap360 = (angle: number): number => ((angle % 360) + 360) % 360;
const sameAngle = (a: number, b: number): boolean => {
  const gap = Math.abs(wrap360(a) - wrap360(b));
  return Math.min(gap, 360 - gap) <= ANGLE_TOLERANCE_DEG;
};

/** World elevation of an elevation reference (plane id / name, or a number of world mm), or why not. */
function worldElevation(slice: CoordinatesSlice, elevation: string | number | undefined): number | string {
  if (elevation === undefined) return 0;
  if (typeof elevation === 'number') return elevation;
  const plane = findNamed(slice.planes, slice.planeOrder, elevation);
  if (plane === undefined) return `no elevation plane "${elevation}"`;
  const frame = plane.system === undefined ? undefined : own(slice.systems, plane.system);
  return plane.elevationMm + (frame?.origin[2] ?? 0);
}

/**
 * @invariant pure query; the point = centre + r (cos a, sin a) in the grid's frame converted once to world; a missing angle / radius is refused, never snapped to the nearest line
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; unknown grid -> CRD_GRID_UNKNOWN; neither / both of angleDeg and angleLabel, or one that is not a line of the grid, or a radius that is not a circle -> CRD_GRID_POINT_INVALID; unknown plane -> CRD_PLANE_UNKNOWN
 */
export const gridPoint = defineCommand({
  name: 'grid_point',
  description:
    'World point at the intersection of a radial grid line and circle (placement by grid intersection): grid (id or name), the line by angleDeg (one of its angles) or angleLabel, ' +
    'the circle by radiusMm (one of its radii), and an optional elevation (an elevation plane id / name, or a world elevation in mm; default 0). Feed data.point to a placement command. ' +
    'data = { point [x, y, z] world mm, local [x, y] in the grid frame, grid { id, name, angleDeg, angleLabel?, radiusMm }, elevationMm }.',
  annotations: { readOnly: true },
  params: z.object({
    grid: z.string().min(1).describe('Id or name of the radial grid.'),
    angleDeg: z.number().describe('One of the grid angles, degrees (give angleDeg or angleLabel).').optional(),
    angleLabel: z.string().describe('Label of one grid line (give angleDeg or angleLabel).').optional(),
    radiusMm: z.number().describe('One of the grid radii, mm.'),
    elevation: z.union([z.string(), z.number()]).describe('Elevation plane id / name, or a world elevation in mm (default 0).').optional(),
  }),
  run: (doc, { grid: reference, angleDeg, angleLabel, radiusMm, elevation }): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'grid_point', code, message, ids);
    if (doc.units !== 'mm') return fail('CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getCoordinates(doc);
    const grid: RadialGrid | undefined = findNamed(slice.grids, slice.gridOrder, reference);
    if (grid === undefined) return fail('CRD_GRID_UNKNOWN', `no radial grid "${reference}"`, [reference]);
    if ((angleDeg === undefined) === (angleLabel === undefined))
      return fail('CRD_GRID_POINT_INVALID', 'give exactly one of angleDeg and angleLabel', [grid.id]);
    const index =
      angleLabel === undefined
        ? grid.anglesDeg.findIndex((angle) => sameAngle(angle, angleDeg as number))
        : (grid.labels ?? []).indexOf(angleLabel);
    const angle = grid.anglesDeg[index];
    if (angle === undefined)
      return fail(
        'CRD_GRID_POINT_INVALID',
        `${angleLabel ?? angleDeg} is not a line of grid ${grid.name} (${grid.anglesDeg.join(', ')} deg)`,
        [grid.id],
      );
    if (!grid.radiiMm.some((radius) => Math.abs(radius - radiusMm) <= RADIUS_TOLERANCE_MM))
      return fail('CRD_GRID_POINT_INVALID', `${radiusMm} mm is not a circle of grid ${grid.name} (${grid.radiiMm.join(', ')} mm)`, [
        grid.id,
      ]);
    const z = worldElevation(slice, elevation);
    if (typeof z === 'string') return fail('CRD_PLANE_UNKNOWN', z);
    const theta = (angle * Math.PI) / 180;
    const local: readonly [number, number] = [grid.centre[0] + radiusMm * Math.cos(theta), grid.centre[1] + radiusMm * Math.sin(theta)];
    const frame = grid.system === undefined ? undefined : own(slice.systems, grid.system);
    const planar: Vec3 = frame === undefined ? [local[0], local[1], 0] : toWorld(frame, [local[0], local[1], 0]);
    const point: Vec3 = [planar[0], planar[1], z];
    return {
      document: doc,
      summary: `Grid ${grid.name} ${grid.labels?.[index] ?? `${angle} deg`} x R${radiusMm}: point [${point.map((value) => Math.round(value * 1e6) / 1e6).join(', ')}] mm.`,
      affected: [],
      data: {
        point,
        local,
        elevationMm: z,
        grid: {
          id: grid.id,
          name: grid.name,
          angleDeg: angle,
          ...(grid.labels?.[index] === undefined ? {} : { angleLabel: grid.labels[index] }),
          radiusMm,
        },
      },
    };
  },
});

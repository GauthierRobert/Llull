/**
 * The plane a support without steel is measured to (S3P-HSP-01, "by reference"): an elevation, a named elevation plane of `doc.systems.coordinates`
 * (read only), a building level, or a building slab (underside for hangers, top for everything that stands on it, only where the pipe point is over the slab).
 * @invariant pure; mm; read only: the planes and the building are never edited
 */

import { own } from '../shared/own';
import { z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import { pointInPolygon } from '@lib/polygon';
import { getBuilding } from '../../building/model';
import type { SlabElement } from '../../building/types';
import { findNamed, getCoordinates } from '../coordinates/model';
import type { SupportReference } from './model';

export interface ReferenceLevel {
  /** Absolute elevation of the plane, mm. */
  readonly levelMm: number;
  /** What the drawing and the summaries call it ("plane TOS-PIPERACK", "slab SL-1 underside"). */
  readonly label: string;
}

/** `reference` of a request: where a support without steel bears (S3P-HSP-01). */
export const referenceSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('elevation').describe('Reference kind "elevation".'),
      elevationMm: z
        .number()
        .finite()
        .describe('Absolute elevation of the plane, mm: a ceiling / floor the supports hang from / stand on.'),
    }),
    z.object({
      kind: z.literal('plane').describe('Reference kind "plane".'),
      plane: z.string().min(1).describe('Elevation plane of the coordinates plugin (add_elevation_plane), by id or name.'),
    }),
    z.object({
      kind: z.literal('level').describe('Reference kind "level".'),
      levelId: z.string().min(1).describe('Building level id or name: its elevation is the plane.'),
    }),
    z.object({
      kind: z.literal('slab').describe('Reference kind "slab".'),
      slabId: z
        .string()
        .min(1)
        .describe(
          'Building slab id or mark: hangers hang from its underside, rests / guides / anchors stand on its top; the support point must be over the slab.',
        ),
    }),
  ])
  .describe(
    'Structure by reference instead of a steel member: { kind: "elevation", elevationMm } | { kind: "plane", plane } | { kind: "level", levelId } | { kind: "slab", slabId }. ' +
      'Hangers need the plane above the pipe, rests / guides / anchors / trunnions below it. The rod / leg length is re-derived from the pipe and the plane, never stored.',
  );

const n = (value: number): string => (Math.round(value * 1000) / 1000).toString();

function slabLevel(doc: CadDocument, slabId: string, hanger: boolean, point: readonly [number, number, number]): ReferenceLevel | string {
  const building = getBuilding(doc);
  const found = own(building.elements, slabId) ?? Object.values(building.elements).find((element) => element.mark === slabId);
  if (found === undefined || found.category !== 'slab') return `no slab ${slabId}`;
  const slab: SlabElement = found;
  const level = own(building.levels, slab.levelId);
  if (level === undefined) return `slab ${slab.mark} is on a level that no longer exists`;
  const xy: [number, number] = [point[0], point[1]];
  if (!pointInPolygon(xy, slab.boundary) || (slab.openings ?? []).some((opening) => pointInPolygon(xy, opening)))
    return `the support point ${JSON.stringify(xy.map((value) => +value.toFixed(3)))} is not over slab ${slab.mark}`;
  const top = level.elevation + slab.offset;
  return hanger
    ? { levelMm: top - slab.thickness, label: `slab ${slab.mark} underside` }
    : { levelMm: top, label: `slab ${slab.mark} top` };
}

/** The plane of `reference` at the plan point `point` for a support that hangs (`hanger`) or stands, or why it cannot be read. */
export function referenceLevel(
  doc: CadDocument,
  reference: SupportReference,
  hanger: boolean,
  point: readonly [number, number, number],
): ReferenceLevel | string {
  switch (reference.kind) {
    case 'elevation':
      return { levelMm: reference.elevationMm, label: `EL ${n(reference.elevationMm)}` };
    case 'plane': {
      const coordinates = getCoordinates(doc);
      const plane = findNamed(coordinates.planes, coordinates.planeOrder, reference.plane);
      if (plane === undefined) return `no elevation plane ${reference.plane}`;
      const frame = plane.system === undefined ? undefined : own(coordinates.systems, plane.system);
      const stored: unknown = Reflect.get(plane, 'worldElevationMm');
      const worldMm = typeof stored === 'number' && Number.isFinite(stored) ? stored : plane.elevationMm + (frame?.origin[2] ?? 0);
      return { levelMm: worldMm, label: `plane ${plane.name}` };
    }
    case 'level': {
      const building = getBuilding(doc);
      const level =
        own(building.levels, reference.levelId) ?? Object.values(building.levels).find((item) => item.name === reference.levelId);
      return level === undefined ? `no building level ${reference.levelId}` : { levelMm: level.elevation, label: `level ${level.name}` };
    }
    case 'slab':
      return slabLevel(doc, reference.slabId, hanger, point);
  }
}

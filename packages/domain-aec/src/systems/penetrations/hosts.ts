/** The hosts a service can cross (FR-SVC-14): slabs, walls, gratings (plates in plan) and steel members (boxes), in building order, with the openings they already have. mm only. */

import type { CadDocument } from '@core/model/types';
import type { Vec2, Vec3 } from '@core/model/vectors';
import type { BuildingModel, WallElement } from '@aec/building/types';
import { getBuilding, orderedElements } from '../../building/model';
import { elementBoxes, boxExtent, type OrientedBox } from '../../industrial/clash/clashBoxes';
import { findGratingType } from '../../plant/structures/grating/gratingTypes';
import { maxOf, minOf } from '@lib/arrayExtrema';
import type { HostKind } from './model';

/** A rectangle cut in a wall (door / window): along the wall from its start, and elevation range. */
export interface WallHole {
  readonly along: readonly [number, number];
  readonly z: readonly [number, number];
}

export interface Host {
  readonly id: string;
  readonly kind: HostKind;
  readonly mark: string;
  /** Oriented box (walls, members). */
  readonly box?: OrientedBox;
  /** Plate (slabs, gratings): plan polygon between two elevations. */
  readonly plate?: {
    readonly polygon: readonly Vec2[];
    readonly zBottom: number;
    readonly zTop: number;
    readonly openings: readonly (readonly Vec2[])[];
  };
  readonly wall?: { readonly wall: WallElement; readonly holes: readonly WallHole[] };
  readonly extent: { readonly min: Vec3; readonly max: Vec3 };
}

const DEFAULT_GRATING_DEPTH_MM = 32;

function wallHost(building: BuildingModel, wall: WallElement): Host | null {
  const level = building.levels[wall.levelId];
  if (level === undefined) return null;
  const [dx, dy] = [wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]];
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  const [ux, uy] = [dx / length, dy / length];
  const zBottom = level.elevation + wall.baseOffset;
  const box: OrientedBox = {
    center: [(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2, zBottom + wall.height / 2],
    axes: [
      [ux, uy, 0],
      [-uy, ux, 0],
      [0, 0, 1],
    ],
    half: [length / 2, wall.thickness / 2, wall.height / 2],
  };
  const holes = orderedElements(building).flatMap((element): WallHole[] =>
    (element.category === 'door' || element.category === 'window') && element.hostId === wall.id
      ? [
          {
            along: [element.offset - element.width / 2, element.offset + element.width / 2],
            z: [zBottom + element.sillHeight, zBottom + element.sillHeight + element.height],
          },
        ]
      : [],
  );
  return { id: wall.id, kind: 'wall', mark: wall.mark, box, wall: { wall, holes }, extent: boxExtent(box) };
}

function plateHost(
  id: string,
  kind: 'slab' | 'grating',
  mark: string,
  polygon: readonly Vec2[],
  zBottom: number,
  zTop: number,
  openings: readonly (readonly Vec2[])[],
): Host {
  const xs = polygon.map((point) => point[0]);
  const ys = polygon.map((point) => point[1]);
  return {
    id,
    kind,
    mark,
    plate: { polygon, zBottom, zTop, openings },
    extent: { min: [minOf(xs), minOf(ys), zBottom], max: [maxOf(xs), maxOf(ys), zTop] },
  };
}

/** Every host of the document, in element order. */
export function collectHosts(doc: CadDocument): Host[] {
  const building = getBuilding(doc);
  const hosts: Host[] = [];
  for (const element of orderedElements(building)) {
    if (element.category === 'wall') {
      const host = wallHost(building, element);
      if (host !== null) hosts.push(host);
    } else if (element.category === 'slab') {
      const level = building.levels[element.levelId];
      if (level === undefined) continue;
      const top = level.elevation + element.offset;
      hosts.push(plateHost(element.id, 'slab', element.mark, element.boundary, top - element.thickness, top, element.openings ?? []));
    } else if (element.category === 'grating') {
      const level = building.levels[element.levelId];
      if (level === undefined) continue;
      const depth = findGratingType(element.gratingType)?.barDepthMm ?? DEFAULT_GRATING_DEPTH_MM;
      const top = level.elevation + element.topOffset;
      hosts.push(plateHost(element.id, 'grating', element.mark, element.boundary, top - depth, top, []));
    } else if (element.category === 'member') {
      const box = elementBoxes(doc, building, element)[0];
      if (box !== undefined) hosts.push({ id: element.id, kind: 'member', mark: element.mark, box, extent: boxExtent(box) });
    }
  }
  return hosts;
}

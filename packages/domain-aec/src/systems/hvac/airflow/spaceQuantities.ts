/**
 * Area and volume of the spaces airflow is computed for (FR-HVC-05): spaces of the `spaces` plugin (world volume, prism or box) and building rooms from
 * `add_room` (plan area x the room height; the level height unless the caller gives one). Read-only; mm documents.
 * @invariant a space without a positive area and height is a reason string, never a zero
 */

import type { CadDocument } from '@core/model/types';
import { polygonArea } from '@lib/polygon';
import { elementsOf, getBuilding } from '../../../building/model';
import { findSpace, getSpaces } from '../../spaces/model';
import { volumeOf } from '../../spaces/volume';

export interface SpaceQuantities {
  /** Space id or room element id (what `AirTerminal.spaceId` refers to). */
  readonly id: string;
  readonly name: string;
  readonly source: 'space' | 'room';
  readonly areaM2: number;
  readonly volumeM3: number;
}

const MM2_TO_M2 = 1e-6;
const MM_TO_M = 1e-3;

function ofSpace(doc: CadDocument, reference: string): SpaceQuantities | string | null {
  const space = findSpace(getSpaces(doc), reference);
  if (space === undefined) return null;
  const volume = volumeOf(doc, space);
  if (volume === null) return `space ${space.id} has no volume (its host object is gone)`;
  const heightM = (volume.max[2] - volume.min[2]) * MM_TO_M;
  const areaM2 =
    (volume.polygon === undefined ? (volume.max[0] - volume.min[0]) * (volume.max[1] - volume.min[1]) : polygonArea(volume.polygon)) *
    MM2_TO_M2;
  if (!(areaM2 > 0) || !(heightM > 0)) return `space ${space.id} has no positive floor area and height`;
  return { id: space.id, name: space.name, source: 'space', areaM2, volumeM3: areaM2 * heightM };
}

function ofRoom(doc: CadDocument, reference: string, roomHeightMm: number | undefined): SpaceQuantities | string | null {
  const building = getBuilding(doc);
  const room = elementsOf(building, 'room').find(
    (candidate) => candidate.id === reference || candidate.name === reference || candidate.mark === reference,
  );
  if (room === undefined) return null;
  const heightMm = roomHeightMm ?? building.levels[room.levelId]?.height;
  const areaM2 = polygonArea(room.boundary) * MM2_TO_M2;
  if (heightMm === undefined || !(heightMm > 0) || !(areaM2 > 0))
    return `room ${room.id} has no positive plan area and height (pass roomHeightMm)`;
  return { id: room.id, name: room.name, source: 'room', areaM2, volumeM3: areaM2 * heightMm * MM_TO_M };
}

/** Quantities of the space or room named by `reference` (space id / unique name, room id / name / mark), or why not. */
export function spaceQuantities(doc: CadDocument, reference: string, roomHeightMm?: number): SpaceQuantities | string {
  return ofSpace(doc, reference) ?? ofRoom(doc, reference, roomHeightMm) ?? `no space or room ${reference}`;
}

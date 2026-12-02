/** Placement point and plan angle of a building element or equipment, as the coordinate and space commands read them. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { isRecord } from '@lib/isRecord';
import { getBuilding } from '../../building/model';
import type { BuildingElement } from '../../building/types';
import { findEquipment } from '../../plant/equipment/commands/equipmentRef';

export interface Placement {
  /** Element id. */
  readonly id: string;
  /** Mark (tag) of the element. */
  readonly tag: string;
  /** World mm: plan location at the level elevation. */
  readonly point: Vec3;
  /** Plan rotation, radians (0 when the element has none). */
  readonly angle: number;
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const plan = (value: unknown): readonly [number, number] | undefined =>
  Array.isArray(value) && finite(value[0]) && finite(value[1]) ? [value[0], value[1]] : undefined;

/** Placement of an element: `location` / `position` / `start` / first `points` entry (plan), level elevation as z. */
export function placementOfElement(doc: CadDocument, element: BuildingElement): Placement | null {
  const record: Record<string, unknown> = isRecord(element) ? element : {};
  const levelId = record['levelId'];
  const level = typeof levelId === 'string' ? getBuilding(doc).levels[levelId] : undefined;
  const points = Array.isArray(record['points']) ? record['points'][0] : undefined;
  const xy = plan(record['location']) ?? plan(record['position']) ?? plan(record['start']) ?? plan(points);
  if (xy === undefined) return null;
  return {
    id: element.id,
    tag: element.mark,
    point: [xy[0], xy[1], level === undefined ? 0 : level.elevation],
    angle: finite(record['angle']) ? record['angle'] : 0,
  };
}

/** The element an agent names by id or mark (equipment marks first), with its placement; null when unknown or unplaced. */
export function placementOf(doc: CadDocument, reference: string): Placement | null {
  const building = getBuilding(doc);
  const equipment = findEquipment(building, reference);
  const element = equipment ?? (Object.hasOwn(building.elements, reference) ? building.elements[reference] : undefined);
  return element === undefined ? null : placementOfElement(doc, element);
}

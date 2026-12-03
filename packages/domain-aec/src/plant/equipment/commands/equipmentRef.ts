/** Addressing of equipment by tag or element id, and the pipes attached to a port. */

import type { BuildingModel, EquipmentElement } from '@aec/building/types';
import { z } from '@core/commands/schema';
import { elementsOf } from '../../../building/model';

export const equipmentRefParam = z
  .string()
  .min(1)
  .describe('Equipment tag (e.g. "V-101", the element mark) or element id (e.g. "equipment-3").');

/** Equipment of one `elements` record by mark (the first in element order, as the scan finds it): read once per record, since records are immutable and commands look equipment up thousands of times. */
const marksOf = new WeakMap<object, ReadonlyMap<string, EquipmentElement>>();

function marksIn(building: BuildingModel): ReadonlyMap<string, EquipmentElement> {
  const known = marksOf.get(building.elements);
  if (known !== undefined) return known;
  const marks = new Map<string, EquipmentElement>();
  for (const element of elementsOf(building, 'equipment')) if (!marks.has(element.mark)) marks.set(element.mark, element);
  marksOf.set(building.elements, marks);
  return marks;
}

/** The equipment whose element id or tag (mark) is `reference`; id wins over tag. */
export function findEquipment(building: BuildingModel, reference: string): EquipmentElement | undefined {
  const byId = Object.hasOwn(building.elements, reference) ? building.elements[reference] : undefined;
  if (byId?.category === 'equipment') return byId;
  return marksIn(building).get(reference);
}

/** Pipe elements whose `from` / `to` names the port id `<tag>:<mark>` (the line-list reference of a pipe to a nozzle). */
export function connectedPipeIds(building: BuildingModel, portId: string): string[] {
  return elementsOf(building, 'pipe')
    .filter((pipe) => pipe.from === portId || pipe.to === portId)
    .map((pipe) => pipe.id);
}

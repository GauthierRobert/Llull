/** Cable end points: an explicit point, or the top centre of the named equipment (level elevation + equipment height at its plan location). */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { getBuilding } from '../../../building/model';
import { findEquipment } from '../../../plant/equipment/commands/equipmentRef';
import type { CableEnd } from '../model';

/** The world point (mm) of a cable end, or why it is unknown. */
export function endPoint(
  doc: CadDocument,
  end: CableEnd,
): { readonly ok: true; readonly point: Vec3 } | { readonly ok: false; readonly reason: string } {
  const building = getBuilding(doc);
  const equipment = end.equipment === undefined ? undefined : findEquipment(building, end.equipment);
  if (end.equipment !== undefined && equipment === undefined)
    return { ok: false, reason: `no equipment with tag or id "${end.equipment}"` };
  if (end.point !== undefined) return { ok: true, point: end.point };
  if (equipment === undefined) return { ok: false, reason: 'the end names neither equipment nor a point' };
  const level = building.levels[equipment.levelId];
  if (level === undefined) return { ok: false, reason: `equipment ${equipment.mark} is on a level that is not in the model` };
  return { ok: true, point: [equipment.location[0], equipment.location[1], level.elevation + equipment.size[2]] };
}

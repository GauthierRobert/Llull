/** The invariant that ties an instrument to the cable end it terminates: the end names the instrument's equipment (checked by import_instruments, the reference update and the load validator). */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { findEquipment } from '../../../plant/equipment/commands/equipmentRef';
import type { CableEnd } from '../model';

/** Why `end` cannot be the end of a cable that terminates on the equipment `equipmentId`, or null (an end without equipment, or an unknown equipment, never conflicts). */
export function endConflict(doc: CadDocument, end: CableEnd | undefined, equipmentId: string | undefined, mark: string): string | null {
  if (end?.equipment === undefined || equipmentId === undefined) return null;
  const found = findEquipment(getBuilding(doc), end.equipment);
  return found === undefined || found.id === equipmentId ? null : `the cable end is on ${end.equipment}, not on ${mark}`;
}

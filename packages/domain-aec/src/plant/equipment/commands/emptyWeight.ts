/** Empty (dry) weight of an equipment: the weight that may be credited against uplift (the contents may be drained). */

import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { EquipmentElement } from '@aec/building/types';

/**
 * Body emptyKg of `equipment_weights` (vessel, exchanger, tank: from the plates; pump, skid, other assemblies: the vendor weight the user gave), null when the equipment only carries an
 * operating weight (a block of `add_equipment`) or no weight at all.
 */
export function emptyWeightKg(doc: CadDocument, element: EquipmentElement): number | null {
  if (element.plant === undefined || element.plant.template.kind === 'block') return null;
  const body = (execute(doc, 'equipment_weights', { equipment: element.id }).data as { body?: { emptyKg?: number } } | undefined)?.body;
  return body?.emptyKg ?? null;
}

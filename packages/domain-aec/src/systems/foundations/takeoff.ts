/** Takeoff lines of equipment foundations for `quantity_takeoff`: concrete m3 and kg, grout m3, formwork m2 and anchor bolts ea (group `equipmentFoundation`). */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { sizedFoundations } from './size';

/** Adds `equipmentFoundation.<type>.m3|kg|m2|ea` and `equipmentFoundation.grout.m3` lines. */
export function addFoundationTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  for (const sized of sizedFoundations(doc)) {
    const label = `Equipment foundations, ${sized.record.type}`;
    takeoff.add(
      'footing',
      sized.record.type,
      label,
      [
        ['ea', 'count', 1],
        ['m3', 'concrete volume', sized.volumeM3],
        ['kg', 'concrete mass', sized.massKg],
        ['m2', 'formwork (sides)', sized.formworkM2],
      ],
      'equipmentFoundation',
    );
    if (sized.groutM3 > 0)
      takeoff.add('footing', 'grout', 'Equipment foundation grout', [['m3', 'grout volume', sized.groutM3]], 'equipmentFoundation');
    takeoff.add(
      'footing',
      'anchor-bolt',
      'Equipment foundation anchor bolts',
      [['ea', 'count', sized.anchorBolts.length]],
      'equipmentFoundation',
    );
  }
}

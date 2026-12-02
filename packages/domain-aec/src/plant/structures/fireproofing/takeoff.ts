/** Takeoff lines of the fireproofing (FR-S3P-17): `fireproofing.<type>-<condition>.m3 | m2 | kg` per protection type and condition, in `quantity_takeoff`. */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../../building/quantities/takeoffBasics';
import { measureFireproofing } from './measure';
import { fireproofingRecords, getFireproofing } from './model';

/** @invariant no line without records or in a non-mm document; records whose host is gone are skipped */
export function addFireproofingTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  if (doc.units !== 'mm') return;
  for (const record of fireproofingRecords(getFireproofing(doc))) {
    const measured = measureFireproofing(doc, record);
    if (!measured.ok) continue;
    const { measure } = measured;
    const label = `Fireproofing ${record.type} (${record.condition})`;
    takeoff.add(
      'member',
      `${record.type}-${record.condition}`,
      label,
      [
        ['m3', 'volume', measure.volumeM3],
        ['m2', 'outer surface', measure.surfaceAreaMm2 / 1e6],
        ['kg', 'mass', measure.massKg],
      ],
      'fireproofing',
    );
  }
}

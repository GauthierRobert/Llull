/** Takeoff lines of duct runs for `quantity_takeoff` (FR-S3P-45): `duct.<shape>.m` corner-to-corner length and `duct.<shape>.m2` sheet area of every sized run (unsized runs are listed by `hvac_takeoff`). */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { sheetAreaM2 } from './commands/takeoff';
import { getHvac } from './model';
import { buildNetwork } from './network/network';

/** Adds the duct lines of every system of `doc`. */
export function addDuctTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  const hvac = getHvac(doc);
  for (const systemId of hvac.systemOrder) {
    for (const { run, geometry } of buildNetwork(hvac, systemId).nodes.values()) {
      if (run.section === 'auto') continue;
      takeoff.add(
        'pipe',
        run.shape,
        `Duct runs, ${run.shape}`,
        [
          ['m', 'length corner to corner', geometry.lengthMm / 1000],
          ['m2', 'sheet area', sheetAreaM2(run.section, geometry.lengthMm)],
        ],
        'duct',
      );
    }
  }
}

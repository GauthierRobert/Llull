/** Takeoff lines of conveyors and chutes for `quantity_takeoff` (group `beltConveyor`, `transferChute`): belt length m and area m2, idler sets ea, pulleys ea, drive ea and kW, chutes ea and steel plate m2. */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { analyse, analyseChute } from './analysis';
import { chutesOf, conveyorsOf, getMaterialHandling } from './model';

export function addMaterialHandlingTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  if (doc.units !== 'mm') return;
  const slice = getMaterialHandling(doc);
  for (const record of conveyorsOf(slice)) {
    const analysis = analyse(record);
    if ('problem' in analysis) continue;
    const metres = analysis.path.lengthMm / 1000;
    const label = `Belt conveyor ${record.beltWidthMm} mm`;
    const key = `w${record.beltWidthMm}`;
    // belt: a closed loop, twice the path length plus the wrap of the two pulleys
    const beltLength = 2 * metres + (Math.PI * (record.headPulleyDiameterMm + record.tailPulleyDiameterMm)) / 2000;
    takeoff.add('conveyor', key, `${label}, path length`, [['m', 'conveyor path length', metres]], 'beltConveyor');
    takeoff.add(
      'conveyor',
      `belt-${key}`,
      `${label}, belt`,
      [
        ['m', 'belt length (loop)', beltLength],
        ['m2', 'belt area', (beltLength * record.beltWidthMm) / 1000],
      ],
      'beltConveyor',
    );
    takeoff.add(
      'conveyor',
      `carry-idler-${key}`,
      `${label}, carry idler sets`,
      [['ea', 'count', Math.max(1, Math.floor(analysis.path.lengthMm / record.idlerSpacingMm))]],
      'beltConveyor',
    );
    takeoff.add(
      'conveyor',
      `return-idler-${key}`,
      `${label}, return idlers`,
      [['ea', 'count', Math.max(1, Math.floor(analysis.path.lengthMm / record.returnIdlerSpacingMm))]],
      'beltConveyor',
    );
    takeoff.add('conveyor', 'pulley', `${label}, pulleys (head and tail)`, [['ea', 'count', 2]], 'beltConveyor');
    takeoff.add('conveyor', 'drive', `${label}, drive`, [['ea', 'count', 1]], 'beltConveyor');
  }
  for (const chute of chutesOf(slice)) {
    const analysis = analyseChute(slice, chute);
    if ('problem' in analysis) continue;
    let streamMm = 0;
    for (let k = 0; k + 1 < analysis.stream.length; k++) {
      const [a, b] = [analysis.stream[k], analysis.stream[k + 1]];
      if (a !== undefined && b !== undefined) streamMm += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    }
    const plateM2 = (streamMm * (2 * chute.widthMm + 2 * chute.depthMm)) / 1e6;
    takeoff.add(
      'conveyor',
      'transfer-chute',
      'Transfer chute',
      [
        ['ea', 'count', 1],
        ['m2', 'plate area (four walls)', plateM2],
      ],
      'transferChute',
    );
  }
}

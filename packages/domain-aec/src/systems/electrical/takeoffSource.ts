/** Takeoff lines of the raceway for `quantity_takeoff` (FR-S3P-45): `racewayCarrier.<type>.m` (corner-to-corner segment length) and `cable.<class>.m` (stored routed length, no termination allowance). */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../building/quantities/takeoffBasics';
import { buildGraph } from './graph/containmentGraph';
import { getElectrical } from './model';
import { ductBankTakeoff } from './schedules/ductBankTakeoff';

/** Adds the carrier and cable lines of `doc`. */
export function addRacewayTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  const electrical = getElectrical(doc);
  const graph = buildGraph(electrical);
  for (const runId of electrical.runOrder) {
    const run = electrical.runs[runId];
    if (run === undefined) continue;
    const lengthMm = (graph.geometry.get(runId)?.segments ?? []).reduce((sum, segment) => sum + segment.lengthMm, 0);
    takeoff.add(
      'raceway',
      run.type,
      `Raceway carriers, ${run.type}`,
      [['m', 'length corner to corner', lengthMm / 1000]],
      'racewayCarrier',
    );
  }
  for (const line of ductBankTakeoff(electrical, graph)) {
    takeoff.add(
      'raceway',
      line.size,
      `Duct bank ${line.size}, conduit`,
      [['m', 'conduit length (ways x run length)', line.conduitLengthM]],
      'ductBankConduit',
    );
    takeoff.add(
      'raceway',
      line.size,
      `Duct bank ${line.size}, concrete`,
      [['m3', 'net concrete volume', line.concreteM3]],
      'ductBankConcrete',
    );
  }
  for (const cableId of electrical.cableOrder) {
    const cable = electrical.cables[cableId];
    const path = electrical.paths[cableId];
    if (cable === undefined || path === undefined) continue;
    takeoff.add('cable', cable.segregation, `Cables, ${cable.segregation}`, [['m', 'routed length', path.routedLengthMm / 1000]], 'cable');
  }
  for (const markerId of electrical.markerOrder ?? []) {
    const marker = electrical.markers?.[markerId];
    if (marker !== undefined) takeoff.add('cableMarker', marker.kind, `Cable markers, ${marker.kind}`, [['ea', 'count', 1]], 'cableMarker');
  }
  for (const instrumentId of electrical.instrumentOrder ?? []) {
    const type = electrical.instruments?.[instrumentId]?.type;
    takeoff.add('instrument', type === undefined || type === '' ? 'untyped' : type, 'Instruments', [['ea', 'count', 1]], 'instrument');
  }
}
